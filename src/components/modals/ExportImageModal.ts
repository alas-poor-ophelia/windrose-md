/**
 * ExportImageModal.ts
 *
 * Native Obsidian modal collecting the options for a map image export: which
 * content is drawn, which map layers go into the image (each with its whole
 * content: cells, tiles, walls, objects and labels) and at what opacity, and
 * whether fog of war is drawn. Resolves with the chosen options, or null when
 * cancelled.
 *
 * Not to be confused with settings/modals/ExportModal.ts, which exports object
 * customizations as JSON.
 */

import type { App, SliderComponent, ToggleComponent } from 'obsidian';
import { Modal, Setting } from 'obsidian';
import type { MapData, MapLayer, LayerId } from '#types/core/map.types';
import type { LayerVisibility } from '#types/contexts/context.types';
import type { ExportImageOptions } from '#types/core/export.types';
import type { MapMood } from '#types/core/mood.types';
import { isMoodNeutral } from '../../mood/moodNormalize';
import { getLayersOrdered, getDefaultExportLayers, getBoardsOrdered, getBoardLayers, getExportGhostLayers } from '../../persistence/layerAccessor';

interface ExportImageModalConfig {
  mapData: MapData;
  /** Current live content visibility; seeds the content toggles */
  visibility: LayerVisibility;
  /**
   * Detail-levels map: the camera's level (the default choice) and the deepest
   * level holding content (the last one offered). Absent on classic maps, or
   * when nothing sits below level 0: no level choice is shown.
   */
  levels?: { current: number; deepest: number };
  /** The map's resolved mood. When it changes the map, an "Apply mood" toggle is offered, on by default. */
  mood?: MapMood;
}

/** Content categories the export renderer honours, in display order */
const CONTENT_TOGGLES: { key: keyof LayerVisibility; name: string; desc: string; hexOnly: boolean }[] = [
  { key: 'grid', name: 'Grid lines', desc: '', hexOnly: false },
  { key: 'objects', name: 'Objects', desc: 'Icons and tokens placed on the map', hexOnly: false },
  { key: 'textLabels', name: 'Text labels', desc: '', hexOnly: false },
  { key: 'regions', name: 'Regions', desc: 'Named region fills', hexOnly: true },
  { key: 'outlines', name: 'Outlines', desc: 'Drawn outline shapes', hexOnly: true }
];

interface ExportLayerGroup {
  /** The floor's name, or null when the rows need no floor heading. */
  heading: string | null;
  rows: { layer: MapLayer; name: string }[];
}

/**
 * The dialog's layer rows, grouped by floor in the Layers panel's order
 * (floors ascending, each floor's top layer first). A map whose floors each
 * hold one layer (Simple mode) lists the floors by name with no headings; a
 * map with one floor lists its layers with no heading.
 */
function exportLayerGroups(mapData: MapData): ExportLayerGroup[] {
  const layerName = (layer: MapLayer): string => layer.name !== '' ? layer.name : String(layer.order + 1);
  const boards = getBoardsOrdered(mapData);
  const topFirst = (layers: MapLayer[]): MapLayer[] => [...layers].reverse();
  if (boards.length < 2) {
    return [{ heading: null, rows: topFirst(getLayersOrdered(mapData)).map(layer => ({ layer, name: layerName(layer) })) }];
  }
  const byBoard = boards.map(board => ({ board, layers: topFirst(getBoardLayers(mapData, board.id)) }));
  const listed = new Set(byBoard.flatMap(({ layers }) => layers.map(layer => layer.id)));
  // A layer pointing at a floor that no longer exists still gets a row.
  const orphans = topFirst(getLayersOrdered(mapData).filter(layer => !listed.has(layer.id)));
  const groups: ExportLayerGroup[] = byBoard.every(({ layers }) => layers.length <= 1)
    ? [{ heading: null, rows: byBoard.flatMap(({ board, layers }) => layers.map(layer => ({ layer, name: board.name }))) }]
    : byBoard
      .filter(({ layers }) => layers.length > 0)
      .map(({ board, layers }) => ({ heading: board.name, rows: layers.map(layer => ({ layer, name: layerName(layer) })) }));
  if (orphans.length > 0) {
    groups.push({ heading: groups.some(g => g.heading !== null) ? 'Other layers' : null, rows: orphans.map(layer => ({ layer, name: layerName(layer) })) });
  }
  return groups;
}

class ExportImageModal extends Modal {
  private mapData: MapData;
  private visibility: LayerVisibility;
  private included: Set<LayerId>;
  private opacities: Map<LayerId, number>;
  private levels: { current: number; deepest: number } | null;
  private level: number | undefined;
  private fog: boolean;
  private ghosts: boolean;
  /** The ghost toggle's row, shown only while the layer selection has a ghost to draw. */
  private ghostSetting: Setting | null = null;
  /** The mood to offer, or null when there is none (absent or None). */
  private mood: MapMood | null;
  private applyMood: boolean;
  private resolved: boolean;
  private resolvePromise!: (value: ExportImageOptions | null) => void;
  private exportButton: HTMLButtonElement | null = null;
  /** Per-layer controls, so Select all / none can update them. */
  private layerToggles = new Map<LayerId, ToggleComponent>();
  private layerSliders = new Map<LayerId, SliderComponent>();

  constructor(app: App, config: ExportImageModalConfig) {
    super(app);
    this.mapData = config.mapData;
    this.visibility = { ...config.visibility };
    this.included = new Set(getDefaultExportLayers(config.mapData).map(layer => layer.id));
    this.opacities = new Map(getLayersOrdered(config.mapData).map(layer => [layer.id, 1]));
    this.levels = config.levels !== undefined && config.levels.deepest > 0 ? config.levels : null;
    this.level = this.levels !== null ? Math.min(this.levels.current, this.levels.deepest) : undefined;
    this.fog = false;
    this.ghosts = false;
    this.mood = config.mood !== undefined && !isMoodNeutral(config.mood) ? config.mood : null;
    this.applyMood = true;
    this.resolved = false;
  }

  private setIncluded(id: LayerId, value: boolean): void {
    if (value) this.included.add(id);
    else this.included.delete(id);
    this.layerSliders.get(id)?.setDisabled(!value);
    if (this.exportButton != null) this.exportButton.disabled = this.included.size === 0;
    this.updateGhostRow();
  }

  /** Whether the current layer selection would draw at least one ghost layer. */
  private hasGhosts(): boolean {
    return getExportGhostLayers(this.mapData, [...this.included]).length > 0;
  }

  private updateGhostRow(): void {
    this.ghostSetting?.settingEl.toggle(this.hasGhosts());
  }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('windrose-export-image-modal');
    this.setTitle('Export as image');

    const isHex = this.mapData.mapType === 'hex';

    new Setting(contentEl).setName('Show').setHeading();

    for (const toggleDef of CONTENT_TOGGLES) {
      if (toggleDef.hexOnly && !isHex) continue;
      const row = new Setting(contentEl)
        .setName(toggleDef.name)
        .addToggle(toggle => {
          toggle.setValue(this.visibility[toggleDef.key] !== false);
          toggle.onChange(value => { this.visibility[toggleDef.key] = value; });
        });
      if (toggleDef.desc !== '') row.setDesc(toggleDef.desc);
    }

    // Offered only when some layer has fog: a player handout hides what the
    // party has not seen. Off by default, so a GM's image shows everything.
    if (this.mapData.layers.some(layer => layer.fogOfWar?.enabled === true)) {
      new Setting(contentEl)
        .setName('Fog of war')
        .setDesc('Cover the fogged areas, for an image to share with players')
        .addToggle(toggle => {
          toggle.setValue(this.fog);
          toggle.onChange(value => { this.fog = value; });
        });
    }

    if (this.mood !== null) {
      new Setting(contentEl)
        .setName('Apply mood')
        .setDesc('Bake the map\'s color grade and vignette into the image')
        .addToggle(toggle => {
          toggle.setValue(this.applyMood);
          toggle.onChange(value => { this.applyMood = value; });
        });
    }

    const levels = this.levels;
    if (levels !== null) {
      new Setting(contentEl)
        .setName('Detail level')
        .setDesc('Deeper levels show finer detail and make a larger image.')
        .addDropdown(dropdown => {
          for (let level = 0; level <= levels.deepest; level++) {
            dropdown.addOption(String(level), level === levels.current ? `Level ${level} (current)` : `Level ${level}`);
          }
          dropdown.setValue(String(this.level ?? levels.deepest));
          dropdown.onChange(value => { this.level = Number(value); });
        });
    }

    const groups = exportLayerGroups(this.mapData);
    const layers = groups.flatMap(group => group.rows.map(row => row.layer));
    const layersHeading = new Setting(contentEl).setName('Layers').setHeading();
    if (layers.length > 1) {
      layersHeading
        .addExtraButton(button => button.setIcon('check-check').setTooltip('Select all').onClick(() => {
          for (const layer of layers) { this.setIncluded(layer.id, true); this.layerToggles.get(layer.id)?.setValue(true); }
        }))
        .addExtraButton(button => button.setIcon('x').setTooltip('Select none').onClick(() => {
          for (const layer of layers) { this.setIncluded(layer.id, false); this.layerToggles.get(layer.id)?.setValue(false); }
        }));
    }

    for (const { heading, rows } of groups) {
      if (heading !== null) contentEl.createDiv({ cls: 'windrose-export-floor-heading', text: heading });
      for (const { layer, name } of rows) this.addLayerRow(contentEl, layer, name);
    }

    // Offered only while the selected layers have a floor below switched on to
    // show faded (the live "Show floor below"); the row follows the layer
    // selection. It sits after the layer list so showing or hiding it never moves
    // a layer toggle. Off by default, like a plain export.
    this.ghostSetting = new Setting(contentEl)
      .setName('Include ghost layers')
      .setDesc('Draw the floor below faded under the image, as in the editor')
      .addToggle(toggle => {
        toggle.setValue(this.ghosts);
        toggle.onChange(value => { this.ghosts = value; });
      });
    this.updateGhostRow();

    contentEl.createEl('p', {
      cls: 'setting-item-description',
      text: 'The image is saved as a PNG in your attachment folder.'
    });

    const buttons = contentEl.createDiv({ cls: 'windrose-modal-buttons' });

    const cancelBtn = buttons.createEl('button', { text: 'Cancel' });
    cancelBtn.onclick = (): void => {
      this.resolved = true;
      this.resolvePromise(null);
      this.close();
    };

    const exportBtn = buttons.createEl('button', { text: 'Export', cls: 'mod-cta' });
    exportBtn.onclick = (): void => {
      this.resolved = true;
      this.resolvePromise(this.buildOptions());
      this.close();
    };
    this.exportButton = exportBtn;
    exportBtn.disabled = this.included.size === 0;
  }

  /** One layer: its include toggle and opacity slider (the slider shows its own value). */
  private addLayerRow(contentEl: HTMLElement, layer: MapLayer, name: string): void {
    new Setting(contentEl)
      .setName(name)
      .setDesc(layer.visible === false ? 'Hidden in the editor. Opacity' : 'Opacity')
      .addSlider(slider => {
        slider.setLimits(10, 100, 5);
        slider.setValue(Math.round((this.opacities.get(layer.id) ?? 1) * 100));
        slider.setDynamicTooltip();
        slider.setDisabled(!this.included.has(layer.id));
        slider.onChange(value => { this.opacities.set(layer.id, value / 100); });
        this.layerSliders.set(layer.id, slider);
      })
      .addToggle(toggle => {
        toggle.setTooltip('Include this layer');
        toggle.setValue(this.included.has(layer.id));
        toggle.onChange(value => this.setIncluded(layer.id, value));
        this.layerToggles.set(layer.id, toggle);
      });
  }

  private buildOptions(): ExportImageOptions {
    return {
      layers: [...this.included].map(id => ({ id, opacity: this.opacities.get(id) ?? 1 })),
      visibility: { ...this.visibility },
      ...(this.fog ? { fog: true } : {}),
      ...(this.ghosts && this.hasGhosts() ? { ghosts: true } : {}),
      ...(this.mood !== null && this.applyMood ? { mood: this.mood } : {}),
      ...(this.level !== undefined ? { level: this.level } : {})
    };
  }

  override onClose(): void {
    this.contentEl.empty();
    this.exportButton = null;
    this.ghostSetting = null;
    this.layerToggles.clear();
    this.layerSliders.clear();
    if (!this.resolved && this.resolvePromise != null) {
      this.resolvePromise(null);
    }
  }

  openAndGetValue(): Promise<ExportImageOptions | null> {
    return new Promise((resolve) => {
      this.resolvePromise = resolve;
      this.open();
    });
  }
}

export { ExportImageModal, exportLayerGroups };
