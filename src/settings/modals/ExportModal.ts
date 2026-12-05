import { TFile } from 'obsidian';
import type { App } from 'obsidian';
import { Modal, Setting, Notice } from 'obsidian';
import type { PluginSettings, ObjectOverride, CustomObject, CustomCategory } from '#types/settings/settings.types';
import { ConfirmModal } from './ConfirmModal';

interface WindrosePlugin {
  settings: PluginSettings;
  saveSettings(): Promise<void>;
}

type OverridesKey = 'hexObjectOverrides' | 'gridObjectOverrides';
type CustomObjectsKey = 'customHexObjects' | 'customGridObjects';
type CategoriesKey = 'customHexCategories' | 'customGridCategories';

interface ExportData {
  windroseMD_objectExport: boolean;
  exportedAt: string;
  version: string;
  mapType: string;
  objectOverrides?: Record<string, ObjectOverride>;
  customObjects?: CustomObject[];
  customCategories?: CustomCategory[];
}

class ExportModal extends Modal {
  private plugin: WindrosePlugin;
  private mapType: string;

  constructor(app: App, plugin: WindrosePlugin, mapType: string = 'grid') {
    super(app);
    this.plugin = plugin;
    this.mapType = mapType;
  }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('windrose-export-modal');

    const mapTypeLabel = this.mapType === 'hex' ? 'hex' : 'grid';
    contentEl.createEl('h2', { text: `Export objects for ${mapTypeLabel} maps` });

    // Get the correct settings keys for this map type
    const overridesKey: OverridesKey = this.mapType === 'hex' ? 'hexObjectOverrides' : 'gridObjectOverrides';
    const customObjectsKey: CustomObjectsKey = this.mapType === 'hex' ? 'customHexObjects' : 'customGridObjects';
    const categoriesKey: CategoriesKey = this.mapType === 'hex' ? 'customHexCategories' : 'customGridCategories';

    const objectOverrides = this.plugin.settings[overridesKey] ?? {};
    const customObjects = this.plugin.settings[customObjectsKey] ?? [];
    const customCategories = this.plugin.settings[categoriesKey] ?? [];

    const hasOverrides = Object.keys(objectOverrides).length > 0;
    const hasCustom = customObjects.length > 0 || customCategories.length > 0;

    // Selection checkboxes
    let exportOverrides = hasOverrides;
    let exportCustom = hasCustom;

    // Explain what will be exported
    if (hasOverrides || hasCustom) {
      contentEl.createEl('p', {
        text: 'Choose what to include in the export file.',
        cls: 'setting-item-description'
      });
    }

    if (hasOverrides) {
      new Setting(contentEl)
        .setName(`Changes to built-in objects (${Object.keys(objectOverrides).length})`)
        .setDesc('New symbols, labels, categories, and order for built-in objects, and which ones are hidden.')
        .addToggle(toggle => toggle
          .setValue(exportOverrides)
          .onChange((v: boolean) => { exportOverrides = v; }));
    }

    if (hasCustom) {
      const customCount = customObjects.length + customCategories.length;
      new Setting(contentEl)
        .setName(`Custom objects and categories (${customCount})`)
        .setDesc(`${customObjects.length} ${customObjects.length === 1 ? 'object' : 'objects'}, ${customCategories.length} ${customCategories.length === 1 ? 'category' : 'categories'}`)
        .addToggle(toggle => toggle
          .setValue(exportCustom)
          .onChange((v: boolean) => { exportCustom = v; }));
    }

    if (!hasOverrides && !hasCustom) {
      contentEl.createEl('p', {
        text: `Nothing to export for ${mapTypeLabel} maps. Change a built-in object or add a custom object first.`,
        cls: 'windrose-export-empty'
      });
      return;
    }

    // Filename input
    const defaultFilename = `windrose-${this.mapType}-objects-${new Date().toISOString().split('T')[0]}.json`;
    let filename = defaultFilename;

    new Setting(contentEl)
      .setName('File name')
      .setDesc('The file is saved in the top folder of your vault.')
      .addText(text => text
        .setValue(filename)
        .onChange((v: string) => { filename = v; }));

    // Export button
    new Setting(contentEl)
      .addButton(btn => btn
        .setButtonText('Export to vault')
        .setCta()
        .onClick(async () => {
          const exportData: ExportData = {
            windroseMD_objectExport: true,
            exportedAt: new Date().toISOString(),
            version: '1.0',
            mapType: this.mapType
          };

          if (exportOverrides && hasOverrides) {
            exportData.objectOverrides = objectOverrides;
          }
          if (exportCustom && hasCustom) {
            if (customObjects.length > 0) exportData.customObjects = customObjects;
            if (customCategories.length > 0) exportData.customCategories = customCategories;
          }

          // Save to vault
          const json = JSON.stringify(exportData, null, 2);
          const finalFilename = filename.endsWith('.json') ? filename : filename + '.json';

          try {
            // Check if file exists
            const existingFile = this.app.vault.getAbstractFileByPath(finalFilename);
            if (existingFile instanceof TFile) {
              if (!await new ConfirmModal(this.app, {
                message: `"${finalFilename}" already exists in your vault. Replace it with this export? The current contents of the file will be lost.`,
                confirmText: 'Replace file',
                isDestructive: true
              }).openAndGetValue()) {
                return;
              }
              await this.app.vault.modify(existingFile, json);
            } else {
              await this.app.vault.create(finalFilename, json);
            }

            new Notice(`Exported objects to "${finalFilename}".`);
            this.close();
          } catch (err: unknown) {
            new Notice(`Export failed: ${(err as Error).message}`);
          }
        }));
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}

export { ExportModal };
