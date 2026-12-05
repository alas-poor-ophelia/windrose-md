import { ItemView, Notice, type WorkspaceLeaf } from 'obsidian';
import { h, render } from 'preact';
import { AppContext } from '../context/AppContext';
import { DungeonMapTracker } from '../DungeonMapTracker';
import { listMapsResult } from '../persistence/fileOperations';
import { flushAll } from '../persistence/saveCoordinator';
import type { MapListEntry } from '../persistence/fileOperations';
import type { MapType } from '#types/core/map.types';

const VIEW_TYPE_WINDROSE_MAP = 'windrose-map-view';

class WindroseMapView extends ItemView {
  private mapId = '';
  private mapName = '';
  private mapType: MapType = 'grid';
  private floatingPanels: Record<string, unknown> = {};
  private dockCollapsed = false;

  constructor(leaf: WorkspaceLeaf) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_WINDROSE_MAP;
  }

  getDisplayText(): string {
    return this.mapName || 'Windrose map';
  }

  override getIcon(): string {
    return 'compass';
  }

  override async onOpen(): Promise<void> {
    this.contentEl.addClass('windrose-full-pane');

    // Escape belongs to the map (cancel the tool action or selection). Obsidian
    // otherwise switches to the previous tab on an Escape nobody prevented. Only
    // the default is prevented, so the map's own document listeners still run.
    this.registerDomEvent(this.contentEl, 'keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape') e.preventDefault();
    });

    this.addAction('copy', 'Copy map block', () => {
      if (!this.mapId) {
        new Notice('Open a map first.');
        return;
      }
      const block = [
        '```windrose-map',
        `id: ${this.mapId}`,
        `name: ${this.mapName}`,
        `type: ${this.mapType}`,
        '```'
      ].join('\n');
      void navigator.clipboard.writeText(block);
      new Notice('Map block copied. Paste it into a note to show this map there.');
    });

    if (this.mapId) {
      this.renderMap();
    } else {
      await this.renderPicker();
    }
  }

  override async onClose(): Promise<void> {
    // Flush BEFORE unmounting: the unmount cleanup's save is unawaited, so if
    // the leaf is closing as part of a shutdown it may never land. Obsidian
    // awaits onClose, which gives the write a real chance to complete.
    await flushAll();
    console.debug('[windrose] view close flush complete');
    render(null, this.contentEl);
  }

  override onResize(): void {
    window.dispatchEvent(new Event('resize'));
  }

  override getState(): Record<string, unknown> {
    return {
      mapId: this.mapId,
      mapName: this.mapName,
      mapType: this.mapType,
      floatingPanels: this.floatingPanels,
      dockCollapsed: this.dockCollapsed,
    };
  }

  override async setState(state: Record<string, unknown>): Promise<void> {
    if (typeof state?.mapId === 'string' && state.mapId !== '') this.mapId = state.mapId;
    if (typeof state?.mapName === 'string' && state.mapName !== '') this.mapName = state.mapName;
    if (typeof state?.mapType === 'string' && state.mapType !== '') this.mapType = state.mapType as MapType;
    if (typeof state?.floatingPanels === 'object' && state.floatingPanels !== null) this.floatingPanels = state.floatingPanels as Record<string, unknown>;
    if (typeof state?.dockCollapsed === 'boolean') this.dockCollapsed = state.dockCollapsed;

    if (this.mapId) {
      this.renderMap();
    } else {
      await this.renderPicker();
    }
  }

  private selectMap(id: string, name: string, type: MapType): void {
    if (id !== this.mapId) {
      // Floating-panel positions are per-map runtime state: without this
      // reset the next map inherits the previous map's floated panels at
      // their old coordinates (windrose-pqv).
      this.floatingPanels = {};
    }
    this.mapId = id;
    this.mapName = name;
    this.mapType = type;
    this.renderMap();
    this.app.workspace.requestSaveLayout();
  }

  /** `ladderM` (new-map dialog preset) is parked by the dialog's host itself; the view only switches maps. */
  private handleMapChange = (id: string, name: string, type: MapType, _ladderM?: number): void => {
    this.selectMap(id, name, type);
  };

  private handleNameChange = (name: string): void => {
    this.mapName = name;
    this.leaf.updateHeader();
    this.titleEl.textContent = this.getDisplayText();
    this.app.workspace.requestSaveLayout();
  };

  private handleMapDeleted = (): void => {
    this.mapId = '';
    this.mapName = '';
    this.mapType = 'grid';
    this.leaf.updateHeader();
    this.titleEl.textContent = this.getDisplayText();
    this.app.workspace.requestSaveLayout();
    void this.renderPicker();
  };

  private handlePanelStateChange = (state: Record<string, unknown>): void => {
    this.floatingPanels = state;
    this.app.workspace.requestSaveLayout();
  };

  private handleDockCollapsedChange = (collapsed: boolean): void => {
    this.dockCollapsed = collapsed;
    this.app.workspace.requestSaveLayout();
  };

  private async renderPicker(): Promise<void> {
    const result = await listMapsResult(this.app);
    render(
      h(FullPaneMapPicker, {
        maps: result.status === 'ok' ? result.maps : [],
        unreadablePath: result.status === 'unreadable' ? result.dataPath : null,
        onSelect: (entry: MapListEntry) => this.selectMap(entry.id, entry.name, entry.type),
      }),
      this.contentEl
    );
  }

  private renderMap(): void {
    render(
      h(AppContext.Provider, { value: this.app },
        h(DungeonMapTracker, {
          key: this.mapId,
          mapId: this.mapId,
          mapName: this.mapName,
          mapType: this.mapType,
          notePath: '',
          mcpKey: this.mapId !== '' ? `__view__:${this.mapId}` : undefined,
          fullPane: true,
          onMapChange: this.handleMapChange,
          onNameChange: this.handleNameChange,
          savedPanelState: this.floatingPanels,
          onPanelStateChange: this.handlePanelStateChange,
          savedDockCollapsed: this.dockCollapsed,
          onDockCollapsedChange: this.handleDockCollapsedChange,
          onMapDeleted: this.handleMapDeleted,
        })
      ),
      this.contentEl
    );
    this.leaf.updateHeader();
    this.titleEl.textContent = this.getDisplayText();
  }
}

interface PickerProps {
  maps: MapListEntry[];
  /** Set when the data file exists but could not be read (DATA-20). */
  unreadablePath: string | null;
  onSelect: (entry: MapListEntry) => void;
}

function FullPaneMapPicker({ maps, unreadablePath, onSelect }: PickerProps): h.JSX.Element {
  if (unreadablePath != null) {
    // A corrupt store is not "no maps": say so, so nobody creates a fresh
    // map on top of it. The in-map recovery panel offers the backup restore.
    return h('div', { className: 'windrose-fullpane-picker' },
      h('div', { className: 'windrose-fullpane-picker-title' }, 'The map data file could not be read'),
      h('div', { className: 'windrose-fullpane-picker-hint' },
        'Your maps are not listed because this file could not be read: ',
        h('code', null, unreadablePath),
        '. To restore it from a backup, open a note that contains a map.'
      )
    );
  }

  if (maps.length === 0) {
    return h('div', { className: 'windrose-fullpane-picker' },
      h('div', { className: 'windrose-fullpane-picker-icon' }, '🧭'),
      h('div', { className: 'windrose-fullpane-picker-title' }, 'No maps yet'),
      h('div', { className: 'windrose-fullpane-picker-hint' },
        'To create one, run the "Insert map" command in a note. It adds a ',
        h('code', null, 'windrose-map'),
        ' code block that holds the map.'
      )
    );
  }

  return h('div', { className: 'windrose-fullpane-picker' },
    h('div', { className: 'windrose-fullpane-picker-title' }, 'Select a map to open'),
    h('div', { className: 'windrose-fullpane-picker-list' },
      maps.map(entry =>
        h('button', {
          key: entry.id,
          className: 'windrose-fullpane-picker-item',
          onClick: () => onSelect(entry),
        },
          h('span', { className: 'windrose-fullpane-picker-item-name' }, entry.name || entry.id),
          h('span', { className: 'windrose-fullpane-picker-item-type' }, entry.type)
        )
      )
    )
  );
}

export { VIEW_TYPE_WINDROSE_MAP, WindroseMapView };
