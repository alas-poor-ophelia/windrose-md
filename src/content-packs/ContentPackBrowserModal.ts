import { Modal, Notice } from 'obsidian';
import type { App } from 'obsidian';
import type { PluginSettings } from '#types/settings/settings.types';
import type { PackType, RegistryPack } from '#types/content-packs/contentPack.types';
import { fetchRegistry } from './registryService';
import { downloadAndInstallPack } from './downloadService';
import { isPackInstalled, getInstalledVersion, hasUpdate, uninstallPack } from './installedPacksService';
import { ConfirmModal } from '../settings/modals/ConfirmModal';

interface PluginLike {
  app: App;
  settings: PluginSettings;
  saveSettings(): Promise<void>;
}

const TAB_CONFIG: { type: PackType; label: string }[] = [
  { type: 'object-pack', label: 'Object packs' },
  { type: 'fog-pack', label: 'Fog textures' },
  { type: 'travel-pack', label: 'Travel packs' },
];

class ContentPackBrowserModal extends Modal {
  private plugin: PluginLike;
  private activeTab: PackType;
  private onInstalled?: () => void;
  private tabButtons: Record<string, HTMLElement> = {};
  private listContainer!: HTMLElement;
  private didInstall = false;

  constructor(app: App, plugin: PluginLike, initialTab: PackType, onInstalled?: () => void) {
    super(app);
    this.plugin = plugin;
    this.activeTab = initialTab;
    this.onInstalled = onInstalled;
  }

  override async onOpen(): Promise<void> {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('windrose-content-pack-modal');

    contentEl.createEl('h2', { text: 'Content library' });

    const tabBar = contentEl.createDiv({ cls: 'windrose-content-pack-tabs' });
    for (const tab of TAB_CONFIG) {
      const btn = tabBar.createEl('button', {
        text: tab.label,
        cls: 'windrose-content-pack-tab' + (this.activeTab === tab.type ? ' active' : ''),
        attr: { type: 'button' },
      });
      btn.onclick = () => {
        if (this.activeTab === tab.type) return;
        this.activeTab = tab.type;
        this.updateTabButtons();
        void this.renderPackList();
      };
      this.tabButtons[tab.type] = btn;
    }

    this.listContainer = contentEl.createDiv({ cls: 'windrose-content-pack-list' });

    await this.renderPackList();
  }

  override onClose(): void {
    if (this.didInstall && this.onInstalled) {
      this.onInstalled();
    }
  }

  private updateTabButtons(): void {
    for (const [type, btn] of Object.entries(this.tabButtons)) {
      if (type === this.activeTab) {
        btn.addClass('active');
      } else {
        btn.removeClass('active');
      }
    }
  }

  private async validateInstalledPacks(): Promise<void> {
    const packs = this.plugin.settings.installedContentPacks;
    if (packs == null || packs.length === 0) return;

    let changed = false;
    const valid = [];
    for (const pack of packs) {
      // Travel packs live in settings, not vault folders — validate there
      if (pack.type === 'travel-pack') {
        const stillPresent = (this.plugin.settings.travelPacks ?? []).some(p => p.id === pack.id);
        if (!stillPresent) {
          changed = true;
          continue;
        }
        valid.push(pack);
        continue;
      }

      const filesExist = await this.app.vault.adapter.exists(pack.vaultPath);
      if (!filesExist) {
        changed = true;
        continue;
      }

      if (pack.type === 'object-pack') {
        const sets = this.plugin.settings.objectSets ?? [];
        const setExists = sets.some(s => s.folderPath === pack.vaultPath);
        if (!setExists) {
          changed = true;
          continue;
        }
      }

      valid.push(pack);
    }

    if (changed) {
      this.plugin.settings.installedContentPacks = valid;
      await this.plugin.saveSettings();
    }
  }

  private async renderPackList(): Promise<void> {
    const container = this.listContainer;
    container.empty();

    container.createDiv({ cls: 'windrose-content-pack-loading', text: 'Loading the content library…' });

    try {
      await this.validateInstalledPacks();
      const registry = await fetchRegistry();
      container.empty();

      const packs = registry.packs.filter(p => p.type === this.activeTab);

      if (packs.length === 0) {
        container.createDiv({
          cls: 'windrose-content-pack-empty',
          text: 'No packs to show. The content library has none of this kind yet, or it could not be reached. Check your internet connection.',
        });
        return;
      }

      for (const pack of packs) {
        this.renderPackItem(container, pack);
      }
    } catch {
      container.empty();
      container.createDiv({
        cls: 'windrose-content-pack-error',
        text: 'Could not load the content library. Check your internet connection and try again.',
      });
    }
  }

  private renderPackItem(container: HTMLElement, pack: RegistryPack): void {
    const item = container.createDiv({ cls: 'windrose-content-pack-item' });

    const info = item.createDiv({ cls: 'windrose-content-pack-info' });
    info.createDiv({ cls: 'windrose-content-pack-name', text: pack.name });
    info.createDiv({ cls: 'windrose-content-pack-author', text: 'by ' + pack.author });
    info.createDiv({ cls: 'windrose-content-pack-desc', text: pack.description });

    const sizeKB = Math.round(pack.size / 1024);
    info.createDiv({ cls: 'windrose-content-pack-meta', text: sizeKB + ' KB · v' + pack.version });

    const action = item.createDiv({ cls: 'windrose-content-pack-action' });
    this.renderPackAction(action, pack);
  }

  private renderPackAction(action: HTMLElement, pack: RegistryPack): void {
    action.empty();
    const installed = isPackInstalled(this.plugin, pack.id);
    const installedVersion = getInstalledVersion(this.plugin, pack.id);

    if (installed && installedVersion != null) {
      const installedPack = (this.plugin.settings.installedContentPacks ?? [])
        .find(p => p.id === pack.id);
      if (installedPack != null && hasUpdate(installedPack, pack)) {
        const updateBtn = action.createEl('button', {
          text: 'Update',
          cls: 'windrose-content-pack-btn windrose-content-pack-btn-update',
          attr: { type: 'button' },
        });
        updateBtn.onclick = () => void this.installPack(pack, updateBtn, true);
      } else {
        action.createSpan({
          text: 'Installed ✓',
          cls: 'windrose-content-pack-installed',
        });
      }
      // Travel packs live in settings, so removing one is clean; other pack
      // types trash vault folders and keep their existing removal paths.
      if (pack.type === 'travel-pack') {
        const uninstallBtn = action.createEl('button', {
          text: 'Uninstall',
          cls: 'windrose-content-pack-btn windrose-content-pack-btn-uninstall',
          attr: { type: 'button' },
        });
        uninstallBtn.onclick = () => void this.uninstallTravelPack(pack, action);
      }
    } else {
      const installBtn = action.createEl('button', {
        text: 'Install',
        cls: 'windrose-content-pack-btn',
        attr: { type: 'button' },
      });
      installBtn.onclick = () => void this.installPack(pack, installBtn);
    }
  }

  private async uninstallTravelPack(pack: RegistryPack, action: HTMLElement): Promise<void> {
    const confirmed = await new ConfirmModal(this.app, {
      message: `Uninstall the travel pack "${pack.name}"? Maps that use it show plain distances without travel times.`,
      confirmText: 'Uninstall',
      isDestructive: true,
    }).openAndGetValue();
    if (!confirmed) return;
    await uninstallPack(this.plugin, pack.id);
    this.didInstall = true;
    this.renderPackAction(action, pack);
  }

  /** Installing a travel pack replaces any pack with its id, local edits included, so ask first */
  private async confirmTravelPackReplace(pack: RegistryPack, isUpdate: boolean): Promise<boolean> {
    if (pack.type !== 'travel-pack') return true;
    const existing = (this.plugin.settings.travelPacks ?? []).find(p => p.id === pack.id);
    if (existing == null) return true;
    return new ConfirmModal(this.app, isUpdate
      ? {
        message: `Update "${existing.name}" to version ${pack.version}? The update replaces the saved pack, including any edits you made to it.`,
        confirmText: 'Update pack',
      }
      : {
        message: `You already have this travel pack, saved as "${existing.name}". Replace it with "${pack.name}"? The saved version is overwritten.`,
        confirmText: 'Replace pack',
      }).openAndGetValue();
  }

  private async installPack(pack: RegistryPack, btn: HTMLElement, isUpdate = false): Promise<void> {
    if (!(await this.confirmTravelPackReplace(pack, isUpdate))) return;
    btn.textContent = 'Installing…';
    btn.addClass('windrose-content-pack-btn-disabled');
    (btn as HTMLButtonElement).disabled = true;

    try {
      await downloadAndInstallPack(this.plugin, pack);
      this.didInstall = true;

      const parent = btn.parentElement;
      if (parent != null) this.renderPackAction(parent, pack);
    } catch (err) {
      btn.textContent = isUpdate ? 'Update' : 'Install';
      btn.removeClass('windrose-content-pack-btn-disabled');
      (btn as HTMLButtonElement).disabled = false;
      new Notice('Could not install "' + pack.name + '". See the developer console for details.');
      console.error('[Windrose] Pack install failed:', err);
    }
  }
}

export { ContentPackBrowserModal };
