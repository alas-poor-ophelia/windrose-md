import type { App } from 'obsidian';
import { Modal, Setting, Notice } from 'obsidian';
import { isFeatureEnabled } from '../../core/featureFlags';
import type { HexWorldMethod } from '../../generation/hexWorldGenerator';

/** What the dialog asks for; the plugin generates and saves the map from it. */
interface HexWorldInsertOptions {
  cols: number;
  rows: number;
  seed: number;
  /** Share of the map under water, 0..1. */
  seaLevel: number;
  surroundWithSea: boolean;
  /** Elevation noise, or growth by neighbour weights. */
  method: HexWorldMethod;
  /** Also place tiles: the type's own tile, else relief and cover tiles stacked. */
  useTiles: boolean;
  autoFog: boolean;
  /** Hexes left clear around the start hex when autoFog is on. */
  revealRadius: number;
}

type OnInsertCallback = (mapName: string, options: HexWorldInsertOptions) => Promise<void>;

const MIN_SIZE = 4;
const MAX_SIZE = 200;

function randomSeed(): number {
  return Math.floor(Math.random() * 1_000_000);
}

class InsertHexWorldModal extends Modal {
  private onInsert: OnInsertCallback;
  private mapName = '';
  private seedText: HTMLInputElement | null = null;
  private options: HexWorldInsertOptions = {
    cols: 40,
    rows: 30,
    seed: randomSeed(),
    seaLevel: 0.4,
    surroundWithSea: true,
    method: 'noise',
    useTiles: false,
    autoFog: true,
    revealRadius: 1,
  };

  constructor(app: App, onInsert: OnInsertCallback) {
    super(app);
    this.onInsert = onInsert;
  }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    this.setTitle('Generate random hex world');

    new Setting(contentEl)
      .setName('Map name')
      .setDesc('Optional. The name of the new map.')
      .addText(text => {
        text.setPlaceholder('The western reaches').setValue(this.mapName).onChange(value => { this.mapName = value; });
        window.setTimeout(() => text.inputEl.focus(), 10);
      });

    const sizeSetting = (name: string, key: 'cols' | 'rows'): void => {
      new Setting(contentEl)
        .setName(name)
        .setDesc(`In hexes, from ${MIN_SIZE} to ${MAX_SIZE}.`)
        .addText(text => {
          text.inputEl.type = 'number';
          text.setValue(String(this.options[key])).onChange(value => {
            const n = Number.parseInt(value, 10);
            if (Number.isFinite(n)) this.options[key] = Math.min(MAX_SIZE, Math.max(MIN_SIZE, n));
          });
        });
    };
    sizeSetting('Width', 'cols');
    sizeSetting('Height', 'rows');

    new Setting(contentEl)
      .setName('Seed')
      .setDesc('The same seed and size always give the same world.')
      .addText(text => {
        text.inputEl.type = 'number';
        text.setValue(String(this.options.seed)).onChange(value => {
          const n = Number.parseInt(value, 10);
          if (Number.isFinite(n)) this.options.seed = n;
        });
        this.seedText = text.inputEl;
      })
      .addExtraButton(btn => btn.setIcon('dice').setTooltip('New seed').onClick(() => {
        this.options.seed = randomSeed();
        if (this.seedText != null) this.seedText.value = String(this.options.seed);
      }));

    new Setting(contentEl)
      .setName('Method')
      .setDesc('Noise draws continents from elevation and moisture. Neighbour rules grow the world hex by hex from the centre, each hex taking a terrain its neighbours favour.')
      .addDropdown(dropdown => dropdown
        .addOption('noise', 'Noise')
        .addOption('neighbours', 'Neighbour rules')
        .setValue(this.options.method)
        .onChange(value => {
          this.options.method = value === 'neighbours' ? 'neighbours' : 'noise';
          this.onOpen();
        }));

    if (this.options.method === 'noise') new Setting(contentEl)
      .setName('Water')
      .setDesc('Share of the map covered by sea and coast.')
      .addSlider(slider => slider
        .setLimits(10, 80, 5)
        .setValue(Math.round(this.options.seaLevel * 100))
        .setDynamicTooltip()
        .onChange(value => { this.options.seaLevel = value / 100; }));

    new Setting(contentEl)
      .setName('Surround with sea')
      .setDesc('Sink the map edges so the land forms a continent.')
      .addToggle(toggle => toggle
        .setValue(this.options.surroundWithSea)
        .onChange(value => { this.options.surroundWithSea = value; }));

    if (isFeatureEnabled('tiles')) {
      new Setting(contentEl)
        .setName('Place tiles')
        .setDesc('Also place tiles from your tile sets. Each terrain type uses the tile it names (a tag or a file name, such as forestedhills); failing that, a tile tagged with its relief (water, coast, plains, hills, mountain) with a tile tagged with its cover (grass, farm, forest, evergreen, jungle, marsh, sand, snow) over it.')
        .addToggle(toggle => toggle
          .setValue(this.options.useTiles)
          .onChange(value => { this.options.useTiles = value; }));
    }

    if (isFeatureEnabled('fogOfWar')) {
      new Setting(contentEl)
        .setName('Cover in fog')
        .setDesc('Covers the world in fog of war except around the start hex. Useful when you explore it yourself.')
        .addToggle(toggle => toggle
          .setValue(this.options.autoFog)
          .onChange(value => { this.options.autoFog = value; }));

      new Setting(contentEl)
        .setName('Clear radius')
        .setDesc('Hexes left clear around the start hex.')
        .addSlider(slider => slider
          .setLimits(0, 5, 1)
          .setValue(this.options.revealRadius)
          .setDynamicTooltip()
          .onChange(value => { this.options.revealRadius = value; }));
    } else {
      this.options.autoFog = false;
    }

    new Setting(contentEl)
      .addButton(btn => btn.setButtonText('Cancel').onClick(() => this.close()))
      .addButton(btn => btn.setButtonText('Generate').setCta().onClick(() => { void this.generate(); }));
  }

  private async generate(): Promise<void> {
    try {
      await this.onInsert(this.mapName.trim() !== '' ? this.mapName.trim() : 'Hex world', { ...this.options });
      this.close();
    } catch (err: unknown) {
      console.error('[Windrose] Hex world generation failed:', err);
      new Notice('Could not generate the hex world: ' + (err as Error).message);
    }
  }

  override onClose(): void {
    this.seedText = null;
    this.contentEl.empty();
  }
}

export { InsertHexWorldModal };
export type { HexWorldInsertOptions };
