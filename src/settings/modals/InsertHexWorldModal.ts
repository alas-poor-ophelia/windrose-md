import type { App } from 'obsidian';
import { Menu, Modal, Setting, Notice } from 'obsidian';
import { isFeatureEnabled } from '../../core/featureFlags';
import type { HexWorldMethod } from '../../generation/hexWorldGenerator';
import { DEFAULT_TERRAIN_TYPES, defaultTerrainSetup, resolveTerrainSetup } from '../../generation/hexTerrainCatalog';
import type { TerrainSetup, TerrainType } from '../../generation/hexTerrainCatalog';
import { COVER_LABELS, RELIEF_LABELS, TerrainTypeModal } from './TerrainTypeModal';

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
  /** Terrain types, active types and neighbour table, used by the `neighbours` method. */
  terrains: TerrainSetup;
  /** Also place tiles: the type's own tile, else relief and cover tiles stacked. */
  useTiles: boolean;
  autoFog: boolean;
  /** Hexes left clear around the start hex when autoFog is on. */
  revealRadius: number;
}

type OnInsertCallback = (mapName: string, options: HexWorldInsertOptions) => Promise<void>;

const MIN_SIZE = 4;
const MAX_SIZE = 200;

/** A deep copy, so edits in the dialog never reach the caller's setup. */
function cloneSetup(setup: TerrainSetup): TerrainSetup {
  return resolveTerrainSetup(structuredClone(setup));
}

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
    terrains: defaultTerrainSetup(),
    useTiles: false,
    autoFog: true,
    revealRadius: 1,
  };

  /** `savedTerrains`: the terrain setup last used, from the plugin settings. */
  constructor(app: App, onInsert: OnInsertCallback, savedTerrains?: unknown) {
    super(app);
    this.onInsert = onInsert;
    this.options.terrains = resolveTerrainSetup(savedTerrains);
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
      .setDesc('Noise draws continents from elevation and moisture. Neighbour rules grow the world hex by hex from the centre, using the terrain types below.')
      .addDropdown(dropdown => dropdown
        .addOption('noise', 'Noise')
        .addOption('neighbours', 'Neighbour rules')
        .setValue(this.options.method)
        .onChange(value => {
          this.options.method = value === 'neighbours' ? 'neighbours' : 'noise';
          this.onOpen();
        }));

    if (this.options.method === 'neighbours') this.renderTerrainList(contentEl);
    else new Setting(contentEl)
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

  /**
   * The active terrain types, each with Edit and Remove, and a button adding
   * a type: an inactive one from the catalogue, or a new custom type.
   * Removing a type only deactivates it (its row and column are kept).
   */
  private renderTerrainList(contentEl: HTMLElement): void {
    new Setting(contentEl)
      .setName('Terrain types')
      .setDesc('The terrains the world is grown from. Edit a terrain to set the chance of each terrain next to it.')
      .setHeading()
      .addExtraButton(btn => btn.setIcon('rotate-ccw').setTooltip('Reset to defaults').onClick(() => {
        this.options.terrains = defaultTerrainSetup();
        this.onOpen();
      }));

    const setup = this.options.terrains;
    const typeOf = (id: string): TerrainType | undefined => setup.types.find(t => t.id === id);
    const listEl = contentEl.createDiv({ cls: 'windrose-hex-terrain-list' });
    for (const id of setup.active) {
      const type = typeOf(id);
      if (type === undefined) continue;
      const row = new Setting(listEl)
        .setName(type.label)
        .setDesc(`${RELIEF_LABELS[type.relief]}, ${COVER_LABELS[type.cover].toLowerCase()}${type.tile !== undefined ? ` · tile ${type.tile}` : ''}`)
        .addExtraButton(btn => btn.setIcon('pencil').setTooltip('Edit').onClick(() => this.editType(type.id)))
        .addExtraButton(btn => btn.setIcon('x').setTooltip('Remove').setDisabled(setup.active.length <= 1).onClick(() => {
          setup.active = setup.active.filter(a => a !== type.id);
          this.onOpen();
        }));
      const swatch = createSpan({ cls: 'windrose-hex-terrain-swatch' });
      swatch.setCssProps({ '--swatch': type.color });
      row.nameEl.prepend(swatch);
    }

    new Setting(listEl).addButton(btn => btn.setIcon('plus').setTooltip('Add terrain type').onClick((evt: MouseEvent) => {
      const menu = new Menu();
      for (const t of setup.types.filter(x => !setup.active.includes(x.id))) {
        menu.addItem(item => item.setTitle(t.label).onClick(() => {
          setup.active = [...setup.active, t.id];
          this.onOpen();
        }));
      }
      if (setup.types.length > setup.active.length) menu.addSeparator();
      menu.addItem(item => item.setTitle('New terrain type…').setIcon('plus').onClick(() => this.newType()));
      menu.showAtMouseEvent(evt);
    }));
  }

  /** Opens the edit dialog for an active type; custom types can be deleted there. */
  private editType(id: string): void {
    const setup = this.options.terrains;
    const type = setup.types.find(t => t.id === id);
    if (type === undefined) return;
    const builtIn = DEFAULT_TERRAIN_TYPES.some(t => t.id === id);
    new TerrainTypeModal(this.app, {
      type,
      row: setup.weights[id] ?? {},
      columns: setup.active.map(a => ({ id: a, label: setup.types.find(t => t.id === a)?.label ?? a })),
      onSave: ({ type: edited, row }) => {
        setup.types = setup.types.map(t => (t.id === id ? edited : t));
        setup.weights[id] = { ...setup.weights[id], ...row };
        this.onOpen();
      },
      onDelete: builtIn ? undefined : () => {
        setup.types = setup.types.filter(t => t.id !== id);
        setup.active = setup.active.filter(a => a !== id);
        delete setup.weights[id];
        for (const r of Object.values(setup.weights)) delete r[id];
        this.onOpen();
      },
    }).open();
  }

  /**
   * Adds a custom type, active, and opens its edit dialog. Its row and its
   * column in the other rows take the defaults its relief and cover give.
   */
  private newType(): void {
    const setup = this.options.terrains;
    let n = 1;
    while (setup.types.some(t => t.id === `custom-${n}`)) n++;
    const type: TerrainType = { id: `custom-${n}`, label: `Terrain ${n}`, relief: 'flat', cover: 'grass', color: '#a0a0a0' };
    this.options.terrains = resolveTerrainSetup({ ...setup, types: [...setup.types, type], active: [...setup.active, type.id] });
    this.onOpen();
    this.editType(type.id);
  }

  private async generate(): Promise<void> {
    try {
      await this.onInsert(this.mapName.trim() !== '' ? this.mapName.trim() : 'Hex world', { ...this.options, terrains: cloneSetup(this.options.terrains) });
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
