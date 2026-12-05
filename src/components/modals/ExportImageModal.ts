/**
 * ExportImageModal.ts
 *
 * Native Obsidian modal collecting the options for a map image export:
 * which map layers are composited (and at what opacity), plus which content
 * categories the canvas renderer draws. Resolves with the chosen options, or
 * null when cancelled.
 *
 * Not to be confused with settings/modals/ExportModal.ts, which exports object
 * customizations as JSON.
 */

import type { App } from 'obsidian';
import { Modal, Setting } from 'obsidian';
import type { MapData, MapLayer, LayerId } from '#types/core/map.types';
import type { LayerVisibility } from '#types/contexts/context.types';
import type { ExportImageOptions } from '#types/core/export.types';
import { getLayersOrdered, getDefaultExportLayers, getBoardsOrdered, getBoardLayers, layerBoardId } from '../../persistence/layerAccessor';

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
}

/** Content categories the export renderer honours, in display order */
const CONTENT_TOGGLES: { key: keyof LayerVisibility; name: string; desc: string; hexOnly: boolean }[] = [
  { key: 'grid', name: 'Grid', desc: 'Draw the grid lines behind the map.', hexOnly: false },
  { key: 'objects', name: 'Objects', desc: 'Include placed objects.', hexOnly: false },
  { key: 'textLabels', name: 'Text labels', desc: 'Include text labels.', hexOnly: false },
  { key: 'regions', name: 'Regions', desc: 'Include named region fills.', hexOnly: true },
  { key: 'outlines', name: 'Outlines', desc: 'Include drawn outline shapes.', hexOnly: true }
];

/**
 * A layer's name as the Layers panel shows it: the floor's name when the
 * floor holds just this layer (Simple mode lists floors only), otherwise the
 * floor and the layer.
 */
function exportLayerName(mapData: MapData, layer: MapLayer): string {
  const layerName = layer.name !== '' ? layer.name : String(layer.order + 1);
  const board = getBoardsOrdered(mapData).find(b => b.id === layerBoardId(layer));
  if (board == null) return layerName;
  return getBoardLayers(mapData, board.id).length === 1 ? board.name : `${board.name}: ${layerName}`;
}

class ExportImageModal extends Modal {
  private mapData: MapData;
  private visibility: LayerVisibility;
  private included: Set<LayerId>;
  private opacities: Map<LayerId, number>;
  private levels: { current: number; deepest: number } | null;
  private level: number | undefined;
  private resolved: boolean;
  private resolvePromise!: (value: ExportImageOptions | null) => void;
  private exportButton: HTMLButtonElement | null = null;

  constructor(app: App, config: ExportImageModalConfig) {
    super(app);
    this.mapData = config.mapData;
    this.visibility = { ...config.visibility };
    this.included = new Set(getDefaultExportLayers(config.mapData).map(layer => layer.id));
    this.opacities = new Map(getLayersOrdered(config.mapData).map(layer => [layer.id, 1]));
    this.levels = config.levels !== undefined && config.levels.deepest > 0 ? config.levels : null;
    this.level = this.levels !== null ? Math.min(this.levels.current, this.levels.deepest) : undefined;
    this.resolved = false;
  }

  private updateExportButton(): void {
    if (this.exportButton == null) return;
    this.exportButton.disabled = this.included.size === 0;
  }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('windrose-export-image-modal');
    contentEl.createEl('h3', { text: 'Export as image' });

    const isHex = this.mapData.mapType === 'hex';

    new Setting(contentEl).setName('Content').setHeading();

    for (const toggleDef of CONTENT_TOGGLES) {
      if (toggleDef.hexOnly && !isHex) continue;
      new Setting(contentEl)
        .setName(toggleDef.name)
        .setDesc(toggleDef.desc)
        .addToggle(toggle => {
          toggle.setValue(this.visibility[toggleDef.key] !== false);
          toggle.onChange(value => { this.visibility[toggleDef.key] = value; });
        });
    }

    const levels = this.levels;
    if (levels !== null) {
      new Setting(contentEl)
        .setName('Detail level')
        .setDesc('The level to draw. Deeper levels show finer detail and make a larger image.')
        .addDropdown(dropdown => {
          for (let level = 0; level <= levels.deepest; level++) {
            dropdown.addOption(String(level), level === levels.current ? `Level ${level} (current)` : `Level ${level}`);
          }
          dropdown.setValue(String(this.level ?? levels.deepest));
          dropdown.onChange(value => { this.level = Number(value); });
        });
    }

    new Setting(contentEl).setName('Layers').setHeading();

    // Top-most layer first, matching the layer panels.
    const layers = [...getLayersOrdered(this.mapData)].reverse();
    for (const layer of layers) {
      new Setting(contentEl)
        .setName(exportLayerName(this.mapData, layer))
        .setDesc('The toggle includes this layer. The slider sets its opacity in the image.')
        .addSlider(slider => {
          slider.setLimits(10, 100, 5);
          slider.setValue(Math.round((this.opacities.get(layer.id) ?? 1) * 100));
          slider.setDynamicTooltip();
          slider.onChange(value => { this.opacities.set(layer.id, value / 100); });
        })
        .addToggle(toggle => {
          toggle.setValue(this.included.has(layer.id));
          toggle.onChange(value => {
            if (value) {
              this.included.add(layer.id);
            } else {
              this.included.delete(layer.id);
            }
            this.updateExportButton();
          });
        });
    }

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
    this.updateExportButton();
  }

  private buildOptions(): ExportImageOptions {
    return {
      layers: [...this.included].map(id => ({ id, opacity: this.opacities.get(id) ?? 1 })),
      visibility: { ...this.visibility },
      ...(this.level !== undefined ? { level: this.level } : {})
    };
  }

  override onClose(): void {
    this.contentEl.empty();
    this.exportButton = null;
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

export { ExportImageModal };
