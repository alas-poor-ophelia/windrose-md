import type { App, TextComponent } from 'obsidian';
import { Modal, Setting, Notice, setTooltip } from 'obsidian';
import { DungeonEssenceVisualizer } from '../DungeonEssenceVisualizer';
import { resolveDungeonStyleColors } from '../../generation/dungeonStyleColors';
import { generateDungeon } from '../../generation/dungeonGenerator';
import type { DungeonResult } from '../../generation/dungeonGenerator';
import { stockDungeon } from '../../generation/objectPlacer';

type DungeonSize = 'small' | 'medium' | 'large';
type DungeonStyleName = 'classic' | 'cavern' | 'fortress' | 'crypt';
type CorridorStyle = 'straight' | 'organic' | 'diagonal';

interface DungeonStyleDefaults {
  circleChance: number;
  corridorStyle: CorridorStyle;
  loopChance: number;
  waterChance: number;
  doorChance: number;
  secretDoorChance: number;
  wideCorridorChance: number;
  roomSizeBias: number;
  diagonalCorridorChance: number;
}

interface VisualizerSettings extends Partial<DungeonStyleDefaults> {
  size: DungeonSize;
  [key: string]: unknown;
}

interface ConfigOverrides {
  circleChance: number | null;
  loopChance: number | null;
  doorChance: number | null;
  secretDoorChance: number | null;
  wideCorridorChance: number | null;
  roomSizeBias: number | null;
  corridorStyle: string | null;
  diagonalCorridorChance: number | null;
  style: string | null;
  objectDensity: number | null;
  monsterWeight: number | null;
  emptyWeight: number | null;
  featureWeight: number | null;
  trapWeight: number | null;
  useTemplates: boolean | null;
  waterChance: number | null;
  autoFogEnabled: boolean;
  [key: string]: unknown;
}

interface SliderRef {
  slider: HTMLInputElement;
  valueDisplay: HTMLSpanElement;
  formatFn: (v: number) => string;
}

interface StockResult {
  objects: Record<string, unknown>[];
  roomAssignments: Record<string, unknown>;
}

interface DungeonInsertOptions {
  distancePerCell: number;
  distanceUnit: string;
  preset: DungeonSize;
  configOverrides: Record<string, unknown>;
  roomCount: number;
  doorCount: number;
  stockingMetadata: {
    rooms: unknown[];
    corridorResult: unknown;
    doorPositions: unknown[];
    entryRoomId?: number | string;
    exitRoomId?: number | string;
    waterRoomIds: Array<number | string>;
    style: string;
  };
  [key: string]: unknown;
}

type OnInsertCallback = (
  mapName: string,
  cells: Record<string, unknown>[],
  objects: Record<string, unknown>[],
  edges: unknown[],
  options: DungeonInsertOptions
) => void | Promise<void>;

const DUNGEON_STYLE_DEFAULTS: Record<DungeonStyleName, DungeonStyleDefaults> = {
  classic: {
    circleChance: 0.3, corridorStyle: 'straight', loopChance: 0.15,
    waterChance: 0.15, doorChance: 0.7, secretDoorChance: 0.05,
    wideCorridorChance: 0.25, roomSizeBias: 0, diagonalCorridorChance: 0.5
  },
  cavern: {
    circleChance: 0.6, corridorStyle: 'organic', loopChance: 0.2,
    waterChance: 0.35, doorChance: 0.3, secretDoorChance: 0.08,
    wideCorridorChance: 0.4, roomSizeBias: 0.3, diagonalCorridorChance: 0.7
  },
  fortress: {
    circleChance: 0, corridorStyle: 'straight', loopChance: 0.08,
    waterChance: 0.05, doorChance: 0.9, secretDoorChance: 0.03,
    wideCorridorChance: 0.5, roomSizeBias: 0.2, diagonalCorridorChance: 0.2
  },
  crypt: {
    circleChance: 0.1, corridorStyle: 'straight', loopChance: 0.02,
    waterChance: 0.1, doorChance: 0.8, secretDoorChance: 0.15,
    wideCorridorChance: 0.1, roomSizeBias: -0.3, diagonalCorridorChance: 0.3
  }
};

function stockGeneratedDungeon(result: DungeonResult, overrides: Record<string, unknown>): StockResult {
  const stockResult = stockDungeon(
    result.metadata.rooms,
    result.metadata.corridorResult,
    result.metadata.doorPositions,
    result.metadata.style || 'classic',
    {
      objectDensity: overrides.objectDensity ?? 1.0,
      monsterWeight: overrides.monsterWeight,
      emptyWeight: overrides.emptyWeight,
      featureWeight: overrides.featureWeight,
      trapWeight: overrides.trapWeight,
      useTemplates: overrides.useTemplates
    },
    {
      entryRoomId: result.metadata.entryRoomId,
      exitRoomId: result.metadata.exitRoomId,
      waterRoomIds: result.metadata.waterRoomIds
    }
  ) as StockResult;
  return stockResult;
}

class InsertDungeonModal extends Modal {
  private onInsert: OnInsertCallback;
  private mapName: string;
  private dungeonSize: DungeonSize;
  private distancePerCell: number;
  private distanceUnit: string;
  private advancedOpen: boolean;
  private dungeonStyle: DungeonStyleName;
  private visualizer: DungeonEssenceVisualizer | null;
  private sliderRefs: Record<string, SliderRef>;
  private corridorSelect: HTMLSelectElement | null;
  private configOverrides: ConfigOverrides;
  private nameInput: TextComponent | null;

  constructor(app: App, onInsert: OnInsertCallback) {
    super(app);
    this.onInsert = onInsert;
    this.mapName = '';
    // Preselected to match the preview, so Generate works straight away
    this.dungeonSize = 'medium';
    this.distancePerCell = 5;
    this.distanceUnit = 'ft';
    this.advancedOpen = false;
    this.dungeonStyle = 'classic';
    this.visualizer = null;
    this.sliderRefs = {};
    this.corridorSelect = null;
    this.nameInput = null;
    this.configOverrides = {
      circleChance: null,
      loopChance: null,
      doorChance: null,
      secretDoorChance: null,
      wideCorridorChance: null,
      roomSizeBias: null,
      corridorStyle: null,
      diagonalCorridorChance: null,
      style: null,
      objectDensity: null,
      monsterWeight: null,
      emptyWeight: null,
      featureWeight: null,
      trapWeight: null,
      useTemplates: null,
      waterChance: null,
      autoFogEnabled: false
    };
  }

  getVisualizerSettings(): VisualizerSettings {
    const base = DUNGEON_STYLE_DEFAULTS[this.dungeonStyle] ?? DUNGEON_STYLE_DEFAULTS.classic;

    const settings: VisualizerSettings = { ...base, size: this.dungeonSize };
    if (this.configOverrides.circleChance !== null) settings.circleChance = this.configOverrides.circleChance;
    if (this.configOverrides.loopChance !== null) settings.loopChance = this.configOverrides.loopChance;
    if (this.configOverrides.corridorStyle !== null) settings.corridorStyle = this.configOverrides.corridorStyle as CorridorStyle;

    return settings;
  }

  updateVisualizer(): void {
    if (this.visualizer) {
      this.visualizer.updateSettings(this.getVisualizerSettings());
    }
  }

  applyVisualizerTint(): void {
    if (!this.visualizer) return;
    const colors = resolveDungeonStyleColors(this.dungeonStyle);
    this.visualizer.applyTint({ line: colors.floor, lineSolid: colors.floor, nodePulse: colors.water });
  }

  /**
   * Non-null config overrides plus the effective generation colors for the
   * selected style (per-style settings overrides over built-in defaults).
   */
  buildGenerationOverrides(): Record<string, unknown> {
    const overrides: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(this.configOverrides)) {
      if (val !== null) overrides[key] = val;
    }
    const colors = resolveDungeonStyleColors(this.dungeonStyle);
    overrides.floorColor = colors.floor;
    overrides.wallColor = colors.wall;
    overrides.waterColor = colors.water;
    return overrides;
  }

  async generateAndInsert(): Promise<void> {
    try {
      const overrides = this.buildGenerationOverrides();

      const result = generateDungeon(this.dungeonSize, undefined, overrides);
      const stockResult = stockGeneratedDungeon(result, overrides);
      const allObjects = [...result.objects, ...stockResult.objects].map(obj => ({ ...obj }));

      // Spread copies: the callback takes plain records, which interface types are not
      await this.onInsert(this.mapName, result.cells.map(cell => ({ ...cell })), allObjects, result.edges ?? [], {
        distancePerCell: this.distancePerCell,
        distanceUnit: this.distanceUnit,
        preset: this.dungeonSize,
        configOverrides: overrides,
        roomCount: result.metadata.roomCount,
        doorCount: result.metadata.doorCount,
        stockingMetadata: {
          rooms: result.metadata.rooms,
          corridorResult: result.metadata.corridorResult,
          doorPositions: result.metadata.doorPositions,
          entryRoomId: result.metadata.entryRoomId,
          exitRoomId: result.metadata.exitRoomId,
          waterRoomIds: result.metadata.waterRoomIds,
          style: result.metadata.style
        }
      });
      this.close();
    } catch (err: unknown) {
      console.error('[Windrose] Dungeon generation failed:', err);
      new Notice('Could not generate the dungeon: ' + (err as Error).message);
    }
  }

  syncSlidersToStyle(): void {
    const defaults = DUNGEON_STYLE_DEFAULTS[this.dungeonStyle] ?? DUNGEON_STYLE_DEFAULTS.classic;

    for (const [key, ref] of Object.entries(this.sliderRefs)) {
      const defaultVal = defaults[key as keyof DungeonStyleDefaults];
      if (defaultVal !== undefined && typeof defaultVal === 'number') {
        ref.slider.value = String(defaultVal);
        ref.valueDisplay.textContent = ref.formatFn(defaultVal);
        this.configOverrides[key] = null;
      }
    }

    if (this.corridorSelect && defaults.corridorStyle) {
      this.corridorSelect.value = defaults.corridorStyle;
      this.configOverrides.corridorStyle = null;
    }

    this.updateVisualizer();
  }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('windrose-insert-dungeon-modal');
    // Marker on the .modal container so its chrome can be softened without a
    // `:has()` selector (which the store flags for selector-invalidation cost).
    this.modalEl.addClass('windrose-insert-dungeon-host');

    // === Header with Visualizer ===
    const headerContainer = contentEl.createDiv({ cls: 'windrose-dungeon-header' });

    const visualizerContainer = headerContainer.createDiv({ cls: 'windrose-dungeon-visualizer' });

    const titleOverlay = headerContainer.createDiv({ cls: 'windrose-dungeon-title-overlay' });
    titleOverlay.createEl('h2', { text: 'Generate random dungeon' });

    this.visualizer = new DungeonEssenceVisualizer(visualizerContainer, {
      height: 180,
      settings: this.getVisualizerSettings(),
      // Main app window's body — popout bodies lack the theme CSS vars.
      themeBody: this.app.workspace.containerEl.ownerDocument.body
    });
    this.applyVisualizerTint();
    this.visualizer.start();

    new Setting(contentEl)
      .setName('Map name')
      .setDesc('Optional. The name of the new map.')
      .addText(text => {
        this.nameInput = text;
        text
          .setPlaceholder('Goblin cave, level 1')
          .onChange((value: string) => {
            this.mapName = value;
          });
        window.setTimeout(() => text.inputEl.focus(), 10);
      });

    const styleContainer = contentEl.createDiv({ cls: 'windrose-dungeon-style-selection' });
    styleContainer.createDiv({ text: 'Style', cls: 'setting-item-name' });
    styleContainer.createDiv({
      text: 'Sets the room shapes, corridors, doors, and water, plus the floor, wall, and water colors. Choosing a style resets the layout sliders in the advanced options.',
      cls: 'setting-item-description'
    });

    const styleRow = styleContainer.createDiv({ cls: 'windrose-dungeon-style-buttons' });

    const styleInfo: Record<DungeonStyleName, { label: string; desc: string }> = {
      classic: { label: 'Classic', desc: 'A mix of rectangular and round rooms, with doors on most entrances' },
      cavern: { label: 'Cavern', desc: 'Round caves joined by winding passages, with no doors and more water' },
      fortress: { label: 'Fortress', desc: 'Rectangular rooms, wide corridors, and a door on almost every entrance' },
      crypt: { label: 'Crypt', desc: 'Small rooms, narrow corridors, and more secret doors' }
    };

    const styleButtons: Record<string, HTMLButtonElement> = {};

    for (const [style, info] of Object.entries(styleInfo)) {
      const btn = styleRow.createEl('button', {
        cls: 'windrose-dungeon-style-btn',
        text: info.label,
        attr: { type: 'button' }
      });
      setTooltip(btn, info.desc);
      const styleColors = resolveDungeonStyleColors(style);
      const swatches = btn.createDiv({ cls: 'windrose-dungeon-style-swatches' });
      for (const swatchColor of [styleColors.floor, styleColors.wall, styleColors.water]) {
        swatches.createSpan({ cls: 'windrose-dungeon-style-swatch' })
          .setCssStyles({ backgroundColor: swatchColor });
      }
      styleButtons[style] = btn;

      btn.onclick = () => {
        this.dungeonStyle = style as DungeonStyleName;
        this.configOverrides.style = style === 'classic' ? null : style;
        Object.values(styleButtons).forEach((b: HTMLButtonElement) => b.removeClass('selected'));
        btn.addClass('selected');
        this.syncSlidersToStyle();
        this.applyVisualizerTint();
      };
    }

    styleButtons.classic.addClass('selected');

    const sizeContainer = contentEl.createDiv({ cls: 'windrose-dungeon-size-selection' });
    sizeContainer.createDiv({ text: 'Dungeon size', cls: 'setting-item-name' });
    sizeContainer.createDiv({
      text: 'Sets how many rooms the dungeon has and how large an area it covers.',
      cls: 'setting-item-description'
    });

    const buttonRow = sizeContainer.createDiv({ cls: 'windrose-dungeon-size-buttons' });

    const presetInfo: Record<DungeonSize, { label: string; desc: string }> = {
      small: { label: 'Small', desc: '3 to 5 rooms in an area of 20 by 20 cells' },
      medium: { label: 'Medium', desc: '8 to 12 rooms in an area of 40 by 40 cells' },
      large: { label: 'Large', desc: '10 to 15 rooms in an area of 60 by 60 cells' }
    };

    const buttons: Record<string, HTMLButtonElement> = {};

    for (const [preset, info] of Object.entries(presetInfo)) {
      const btn = buttonRow.createEl('button', {
        cls: 'windrose-dungeon-size-btn',
        text: info.label,
        attr: { type: 'button' }
      });
      setTooltip(btn, info.desc);
      buttons[preset] = btn;
      if (preset === this.dungeonSize) btn.addClass('selected');

      btn.onclick = () => {
        this.dungeonSize = preset as DungeonSize;
        Object.values(buttons).forEach((b: HTMLButtonElement) => b.removeClass('selected'));
        btn.addClass('selected');
        this.updateVisualizer();
      };
    }

    const distContainer = contentEl.createDiv({ cls: 'windrose-dungeon-size-selection' });
    distContainer.createDiv({ text: 'Map scale', cls: 'setting-item-name' });
    distContainer.createDiv({
      text: 'The distance one cell covers. The measure tool uses it.',
      cls: 'setting-item-description'
    });

    const distRow = distContainer.createDiv({ cls: 'windrose-dungeon-distance-row' });

    const distInput = distRow.createEl('input', {
      type: 'number',
      value: String(this.distancePerCell),
      attr: { min: '1', step: '1' }
    });
    distInput.addEventListener('change', (e: Event) => {
      this.distancePerCell = parseInt((e.target as HTMLInputElement).value) || 5;
    });

    distRow.createSpan({ text: 'Per cell. Unit:' });

    const unitInput = distRow.createEl('input', {
      type: 'text',
      value: this.distanceUnit
    });
    unitInput.addEventListener('change', (e: Event) => {
      this.distanceUnit = (e.target as HTMLInputElement).value || 'ft';
    });

    const advancedContainer = contentEl.createDiv({ cls: 'windrose-dungeon-advanced' });

    const advancedHeader = advancedContainer.createDiv({ cls: 'windrose-dungeon-advanced-header' });
    const chevron = advancedHeader.createSpan({ cls: 'windrose-dungeon-advanced-chevron', text: '▶' });
    advancedHeader.createSpan({ text: 'Advanced options' });

    const advancedContent = advancedContainer.createDiv({ cls: 'windrose-dungeon-advanced-content' });
    advancedContent.hide();

    advancedHeader.onclick = () => {
      this.advancedOpen = !this.advancedOpen;
      advancedContent.toggle(this.advancedOpen);
      chevron.textContent = this.advancedOpen ? '▼' : '▶';
    };

    const createSlider = (container: HTMLElement, label: string, key: string, min: number, max: number, step: number, defaultVal: number, formatFn: (v: number) => string): { slider: HTMLInputElement; valueDisplay: HTMLSpanElement } => {
      const row = container.createDiv({ cls: 'windrose-dungeon-slider-row' });
      row.createEl('label', { text: label });

      const sliderContainer = row.createDiv({ cls: 'windrose-dungeon-slider-container' });
      const slider = sliderContainer.createEl('input', {
        type: 'range',
        attr: { min: String(min), max: String(max), step: String(step) }
      });
      slider.value = String(defaultVal);

      const valueDisplay = sliderContainer.createSpan({
        cls: 'windrose-dungeon-slider-value',
        text: formatFn(defaultVal)
      });

      slider.addEventListener('input', (e: Event) => {
        const val = parseFloat((e.target as HTMLInputElement).value);
        valueDisplay.textContent = formatFn(val);
        this.configOverrides[key] = val;
        this.updateVisualizer();
      });

      this.sliderRefs[key] = { slider, valueDisplay, formatFn };

      return { slider, valueDisplay };
    };

    const pct = (v: number): string => `${Math.round(v * 100)}%`;
    const biasLabel = (v: number): string => {
      if (v < -0.3) return 'Smaller';
      if (v > 0.3) return 'Larger';
      return 'Normal';
    };

    createSlider(advancedContent, 'Circular rooms', 'circleChance', 0, 1, 0.05, 0.3, pct);
    createSlider(advancedContent, 'Extra corridors', 'loopChance', 0, 0.5, 0.05, 0.15, pct);
    createSlider(advancedContent, 'Door frequency', 'doorChance', 0, 1, 0.05, 0.7, pct);
    createSlider(advancedContent, 'Secret doors', 'secretDoorChance', 0, 1, 0.05, 0.05, pct);
    createSlider(advancedContent, 'Wide corridors', 'wideCorridorChance', 0, 1, 0.05, 0.25, pct);
    createSlider(advancedContent, 'Room size', 'roomSizeBias', -1, 1, 0.1, 0, biasLabel);

    const corridorRow = advancedContent.createDiv({ cls: 'windrose-dungeon-slider-row' });
    corridorRow.createEl('label', { text: 'Corridor style' });
    const corridorToggleContainer = corridorRow.createDiv({ cls: 'windrose-dungeon-toggle-container' });

    const corridorSelect = corridorToggleContainer.createEl('select', { cls: 'windrose-dungeon-select' });
    corridorSelect.createEl('option', { value: 'straight', text: 'Straight' });
    corridorSelect.createEl('option', { value: 'organic', text: 'Winding' });
    corridorSelect.createEl('option', { value: 'diagonal', text: 'Diagonal' });
    corridorSelect.value = 'straight';
    this.corridorSelect = corridorSelect;

    corridorSelect.addEventListener('change', (e: Event) => {
      this.configOverrides.corridorStyle = (e.target as HTMLSelectElement).value;
      this.updateVisualizer();
    });

    const diagonalLabel = (v: number): string => v === 0 ? 'None' : `${Math.round(v * 100)}%`;
    createSlider(advancedContent, 'Diagonal corridors', 'diagonalCorridorChance', 0, 1, 0.1, 0.5, diagonalLabel);

    advancedContent.createDiv({ cls: 'windrose-dungeon-section-header', text: 'Environment' });

    const waterLabel = (v: number): string => v === 0 ? 'None' : `${Math.round(v * 100)}%`;
    createSlider(advancedContent, 'Rooms with water', 'waterChance', 0, 0.5, 0.05, 0.15, waterLabel);

    advancedContent.createDiv({ cls: 'windrose-dungeon-section-header', text: 'Object placement' });

    const densityLabel = (v: number): string => v < 0.75 ? 'Sparse' : v > 1.25 ? 'Dense' : 'Normal';
    createSlider(advancedContent, 'Object density', 'objectDensity', 0.5, 2, 0.1, 1.0, densityLabel);

    const templateRow = advancedContent.createDiv({ cls: 'windrose-dungeon-slider-row' });
    templateRow.createEl('label', { text: 'Themed rooms' });
    const templateToggleContainer = templateRow.createDiv({ cls: 'windrose-dungeon-toggle-container' });
    const templateCheckbox = templateToggleContainer.createEl('input', {
      type: 'checkbox',
      attr: { id: 'windrose-template-toggle' }
    });
    templateCheckbox.checked = true;
    templateToggleContainer.createEl('label', {
      attr: { for: 'windrose-template-toggle' },
      text: 'Enable',
      cls: 'windrose-checkbox-label'
    });
    templateCheckbox.addEventListener('change', (e: Event) => {
      this.configOverrides.useTemplates = (e.target as HTMLInputElement).checked;
    });
    advancedContent.createDiv({
      cls: 'windrose-checkbox-hint',
      text: 'Furnishes some larger rooms as a library, storage room, shrine, barracks, treasury, or guard room.'
    });

    advancedContent.createDiv({ cls: 'windrose-dungeon-subsection', text: 'Room contents' });
    createSlider(advancedContent, 'Monster rooms', 'monsterWeight', 0, 1, 0.05, 0.33, pct);
    createSlider(advancedContent, 'Empty rooms', 'emptyWeight', 0, 1, 0.05, 0.33, pct);
    createSlider(advancedContent, 'Furnished rooms', 'featureWeight', 0, 1, 0.05, 0.17, pct);
    createSlider(advancedContent, 'Trapped rooms', 'trapWeight', 0, 1, 0.05, 0.17, pct);

    advancedContent.createDiv({ cls: 'windrose-dungeon-section-header', text: 'Fog of war' });

    const fogRow = advancedContent.createDiv({ cls: 'windrose-dungeon-slider-row' });
    fogRow.createEl('label', { text: 'Start covered in fog' });
    const fogToggleContainer = fogRow.createDiv({ cls: 'windrose-dungeon-toggle-container' });
    const fogCheckbox = fogToggleContainer.createEl('input', {
      type: 'checkbox',
      attr: { id: 'windrose-fog-toggle' }
    });
    fogCheckbox.checked = false;
    fogToggleContainer.createEl('label', {
      attr: { for: 'windrose-fog-toggle' },
      text: 'Enable',
      cls: 'windrose-checkbox-label'
    });
    fogCheckbox.addEventListener('change', (e: Event) => {
      this.configOverrides.autoFogEnabled = (e.target as HTMLInputElement).checked;
    });
    advancedContent.createDiv({
      cls: 'windrose-checkbox-hint',
      text: 'Covers the new dungeon in fog of war, except the entrance room. Useful when you explore it yourself.'
    });

    const buttonContainer = contentEl.createDiv({ cls: 'windrose-modal-buttons' });

    const cancelBtn = buttonContainer.createEl('button', { text: 'Cancel' });
    cancelBtn.onclick = () => this.close();

    const generateBtn = buttonContainer.createEl('button', { text: 'Generate', cls: 'mod-cta' });
    generateBtn.onclick = async () => {
      await this.generateAndInsert();
    };

    contentEl.addEventListener('keydown', (e: KeyboardEvent) => { void (async () => {
      if (e.key === 'Enter') {
        e.preventDefault();
        await this.generateAndInsert();
      }
    })(); });
  }

  override onClose(): void {
    if (this.visualizer) {
      this.visualizer.destroy();
      this.visualizer = null;
    }
    this.sliderRefs = {};
    this.corridorSelect = null;
    this.contentEl.empty();
  }
}

export { InsertDungeonModal };
export type { DungeonInsertOptions };
