import { Modal, Setting, Notice } from 'obsidian';
import { TFile } from 'obsidian';
import type { App } from 'obsidian';
import type { PluginSettings } from '#types/settings/settings.types';
import { ObjectSetHelpers } from '../helpers/objectSetHelpers';
import { FolderSuggest } from '../helpers/FolderSuggest';

interface WindrosePlugin {
  app: App;
  settings: PluginSettings;
  saveSettings(): Promise<void>;
}

interface ObjectSetImportData {
  windroseMD_objectSet?: boolean;
  hex?: Record<string, unknown>;
  grid?: Record<string, unknown>;
  [key: string]: unknown;
}

class ObjectSetImportModal extends Modal {
  private plugin: WindrosePlugin;
  private onImport: () => void;

  constructor(app: App, plugin: WindrosePlugin, onImport: () => void) {
    super(app);
    this.plugin = plugin;
    this.onImport = onImport;
  }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('windrose-import-modal');

    contentEl.createEl('h2', { text: 'Import object set from folder' });

    contentEl.createEl('p', {
      text: 'Choose a vault folder that contains an objects.json file, such as a folder made by exporting a set.',
      cls: 'setting-item-description'
    });

    let folderPath = '';
    const previewArea = contentEl.createDiv({ cls: 'windrose-import-preview' });
    previewArea.hide();

    new Setting(contentEl)
      .setName('Folder path')
      .setDesc('Path from the top of your vault.')
      .addSearch(search => {
        new FolderSuggest(this.app, search.inputEl);
        search
          .setPlaceholder('Path/to/set-folder')
          .onChange((v: string) => { folderPath = v.trim(); });
      })
      .addButton(btn => btn
        .setButtonText('Preview')
        .onClick(async () => {
          previewArea.empty();

          if (!folderPath) {
            previewArea.createEl('p', { text: 'Enter a folder path first.', cls: 'windrose-import-error' });
            previewArea.show();
            return;
          }

          const folder = this.app.vault.getAbstractFileByPath(folderPath) as { children?: unknown[] } | null;
          if (!folder || !folder.children) {
            previewArea.createEl('p', { text: 'Folder not found: ' + folderPath, cls: 'windrose-import-error' });
            previewArea.show();
            return;
          }

          const jsonFile = this.app.vault.getAbstractFileByPath(folderPath + '/objects.json');
          if (!(jsonFile instanceof TFile)) {
            previewArea.createEl('p', { text: 'No objects.json found in this folder.', cls: 'windrose-import-error' });
            previewArea.show();
            return;
          }

          try {
            const content = await this.app.vault.read(jsonFile);
            const data = JSON.parse(content) as ObjectSetImportData;

            if (data.windroseMD_objectSet !== true) {
              previewArea.createEl('p', { text: 'The objects.json file in this folder is not a Windrose object set.', cls: 'windrose-import-error' });
              previewArea.show();
              return;
            }

            previewArea.createEl('p', { text: 'Valid object set: ' + ((data.name as string) || 'Unnamed') });

            const scope: string[] = [];
            if (data.hex != null) {
              const hexData = data.hex;
              const objCount = ((hexData.customObjects as unknown[]) ?? []).length;
              const overCount = Object.keys((hexData.objectOverrides as Record<string, unknown>) ?? {}).length;
              scope.push('Hex maps: ' + objCount + (objCount === 1 ? ' custom object, ' : ' custom objects, ') + overCount + (overCount === 1 ? ' changed built-in object' : ' changed built-in objects'));
            }
            if (data.grid != null) {
              const gridData = data.grid;
              const objCount = ((gridData.customObjects as unknown[]) ?? []).length;
              const overCount = Object.keys((gridData.objectOverrides as Record<string, unknown>) ?? {}).length;
              scope.push('Grid maps: ' + objCount + (objCount === 1 ? ' custom object, ' : ' custom objects, ') + overCount + (overCount === 1 ? ' changed built-in object' : ' changed built-in objects'));
            }
            for (const line of scope) {
              previewArea.createEl('p', { text: line, cls: 'setting-item-description' });
            }

            // Check for duplicate name
            const existing = (this.plugin.settings.objectSets ?? []).find(s => s.name === data.name);
            if (existing) {
              previewArea.createEl('p', {
                text: 'A set named "' + (data.name as string) + '" already exists. The imported set will get a number after its name.',
                cls: 'windrose-import-note'
              });
            }

            previewArea.show();
          } catch (err: unknown) {
            previewArea.createEl('p', { text: 'Could not read objects.json: ' + (err as Error).message, cls: 'windrose-import-error' });
            previewArea.show();
          }
        }));

    const buttons = contentEl.createDiv({ cls: 'windrose-modal-buttons' });

    const cancelBtn = buttons.createEl('button', { text: 'Cancel' });
    cancelBtn.onclick = () => this.close();

    const importBtn = buttons.createEl('button', { text: 'Import', cls: 'mod-cta' });
    importBtn.onclick = async () => {
      if (!folderPath) {
        new Notice('Enter a folder path first.');
        return;
      }

      try {
        const set = await ObjectSetHelpers.importSetFromFolder(this.plugin, folderPath);
        await this.plugin.saveSettings();
        new Notice('Imported object set "' + set.name + '".');
        this.onImport();
        this.close();
      } catch (err: unknown) {
        new Notice('Import failed: ' + (err as Error).message);
      }
    };
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}

export { ObjectSetImportModal };
