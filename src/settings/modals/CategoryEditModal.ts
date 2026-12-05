import type { App} from 'obsidian';
import { Modal, Setting, Notice } from 'obsidian';
import type { PluginSettings, CustomCategory } from '#types/settings/settings.types';
import { mintId } from '../../core/ids';

interface WindrosePlugin {
  settings: PluginSettings;
  saveSettings(): Promise<void>;
}

type CategoriesKey = 'customHexCategories' | 'customGridCategories';

class CategoryEditModal extends Modal {
  private plugin: WindrosePlugin;
  private existingCategory: CustomCategory | null;
  private onSave: () => void;
  private mapType: string;
  private label: string;
  private order: number;

  constructor(app: App, plugin: WindrosePlugin, existingCategory: CustomCategory | null, onSave: () => void, mapType: string = 'grid') {
    super(app);
    this.plugin = plugin;
    this.existingCategory = existingCategory;
    this.onSave = onSave;
    this.mapType = mapType;

    this.label = existingCategory?.label ?? '';
    this.order = existingCategory?.order ?? 100;
  }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('windrose-category-edit-modal');

    const isEditing = !!this.existingCategory;

    contentEl.createEl('h2', { text: isEditing ? 'Edit category' : 'Add custom category' });

    let nameInputEl: HTMLInputElement | null = null;
    new Setting(contentEl)
      .setName('Name')
      .setDesc('Shown as the heading above the objects in this category.')
      .addText(text => {
        nameInputEl = text.inputEl;
        text.setValue(this.label)
          .setPlaceholder('Alchemy')
          .onChange((value: string) => {
            this.label = value;
          });
      });

    // Focus the name input after a short delay
    if (nameInputEl != null) {
      window.setTimeout(() => (nameInputEl as HTMLInputElement).focus(), 50);
    }

    new Setting(contentEl)
      .setName('Sort order')
      .setDesc('Categories are listed from the lowest number to the highest. Built-in categories use 0 to 50.')
      .addText(text => text
        .setValue(String(this.order))
        .setPlaceholder('100')
        .onChange((value: string) => {
          const num = parseInt(value, 10);
          if (!isNaN(num)) {
            this.order = num;
          }
        }));

    const buttonContainer = contentEl.createDiv({ cls: 'windrose-modal-buttons' });

    const cancelBtn = buttonContainer.createEl('button', { text: 'Cancel' });
    cancelBtn.onclick = () => this.close();

    const saveBtn = buttonContainer.createEl('button', { text: 'Save', cls: 'mod-cta' });
    saveBtn.onclick = () => this.save();
  }

  save(): void {
    if (!this.label || this.label.trim().length === 0) {
      new Notice('Enter a category name.');
      return;
    }

    // Get the correct settings key for this map type
    const categoriesKey: CategoriesKey = this.mapType === 'hex' ? 'customHexCategories' : 'customGridCategories';

    this.plugin.settings[categoriesKey] ??= [];

    const categories = this.plugin.settings[categoriesKey];

    if (this.existingCategory) {
      const existing = this.existingCategory;
      const idx = categories.findIndex((c: CustomCategory) => c.id === existing.id);
      if (idx !== -1) {
        categories[idx] = {
          ...categories[idx],
          label: this.label.trim(),
          order: this.order
        };
      }
    } else {
      const newCategory: CustomCategory = {
        id: mintId('custom-cat'),
        label: this.label.trim(),
        order: this.order
      };

      categories.push(newCategory);
    }

    this.onSave();
    this.close();
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}

export { CategoryEditModal };
