import type { ExtraButtonComponent, SettingDefinitionItem, SettingGroupItem } from 'obsidian';
import { Notice, Platform } from 'obsidian';
import type { TravelPack } from '#types/settings/travelPack.types';
import { BUILT_IN_COLORS } from '../core/settingsAccessor';
import { isFeatureEnabled } from '../core/featureFlags';
import { ContentPackBrowserModal } from '../content-packs/ContentPackBrowserModal';
import {
  createTravelPack,
  reassignClashingTravelIds,
  removeTravelPack,
  serializeTravelPack,
  setTravelPackEnabled,
  upsertTravelPack,
  validateTravelPackImport,
} from '../travel/travelPackOperations';
import { ColorHelpers } from './helpers/colorHelpers';
import { FolderSuggest } from './helpers/FolderSuggest';
import { runFolderDetection, FOLDER_DETECT_DEBOUNCE_MS } from './helpers/folderDetection';
import { ColorEditModal } from './modals/ColorEditModal';
import { ConfirmModal } from './modals/ConfirmModal';
import { TravelPackEditModal } from './modals/TravelPackEditModal';
import { AddTilesModal } from './modals/AddTilesModal';
import { FilePckSource, parsePck } from '../content-packs/pckParser';
import { restoreDdClassification } from '../content-packs/ddImportCore';
import type { SettingsTabThis } from './tabs/settingsTabContext';
import { scanTilesetFolder, isBundleFailureState, bundleFailureLabel } from '../assets/tilesetScan';
import type { BundleState } from '../assets/bundles/bundleRegistry';
import {
  entriesFor, getBundleModes, getBundleSegments, getBundleStateInfo, isBundleWriteInProgress, subscribeBundleRegistry,
} from '../assets/bundles/bundleRegistry';
import { bundleFolderInPlace } from '../assets/bundles/bundleFolderInPlace';
import { compactBundleRefusal, compactExistingBundle } from '../assets/bundles/bundleCompactExisting';
import { unbundleFolder, unbundleRefusal } from '../assets/bundles/bundleUnbundle';
import { cleanupBundleOrphans, listBundleOrphans, partitionOrphans } from '../assets/bundles/bundleCleanup';
import type { BundleOrphan } from '../assets/bundles/bundleCleanup';
import { SHARDS_DIR, SHARD_EXT } from '../assets/bundles/bundleFormat';
import {
  bundleFolderConfirmMessage, compactBundleConfirmMessage, formatCompactBundleResult, formatBundleBadge, formatBundleFolderResult, isBundleBadgeProblem,
  cleanupConfirmMessage, formatCleanupResult, formatUnbundleResult, unbundleConfirmMessage,
} from './helpers/bundleStatus';

// settingDefinitionLists.ts
// Declarative Settings API (Obsidian 1.13+) list sections: Color palette,
// Travel packs, and Tile sets. Phase 2 of the migration in
// docs/proposals/settings-api-migration.md. Section shape: an intro group
// carries the section heading (native lists force delete/drag affordances
// onto EVERY item row, so intro text cannot live inside a list that uses
// onDelete), then the bare list with its addItem affordance, then a trailing
// group with the section's manage/browse action rows.

// The 1.13 declarative renderer silently drops control-less items whose name
// is empty (verified live on 1.13.4: getElementForDefinition returns
// undefined for them). A no-op render callback makes the row render as a
// plain description paragraph, matching the imperative tab's intro text.
function infoItem(desc: string): SettingGroupItem {
  return { name: '', desc, searchable: false, render: () => {} };
}

// Obsidian keys declarative rows by their name ("duplicate setting key"
// console error, flaky re-render reconciliation on collision), so rows built
// from user-named data (packs, colors) get a " (2)", " (3)" suffix on exact
// duplicates.
function dedupeRowNames(rows: SettingGroupItem[]): SettingGroupItem[] {
  const seen = new Map<string, number>();
  return rows.map(row => {
    if (!('name' in row) || row.name === '') return row;
    const count = (seen.get(row.name) ?? 0) + 1;
    seen.set(row.name, count);
    return count === 1 ? row : { ...row, name: `${row.name} (${count})` };
  });
}

/** Shape of a resolved palette color row (ColorHelpers.getResolved element) */
interface DisplayColor {
  id: string;
  color: string;
  label: string;
  opacity?: number;
  isBuiltIn?: boolean;
  isModified?: boolean;
  isCustom?: boolean;
}

// --- Color palette ---

function saveAndRebuild(tab: SettingsTabThis): void {
  tab.settingsChanged = true;
  void tab.plugin.saveSettings().then(() => tab.update());
}

function colorRow(tab: SettingsTabThis, color: DisplayColor, isHidden: boolean): SettingGroupItem {
  const opacity = color.opacity ?? 1;
  const hexText = opacity < 1 ? `${color.color}, ${Math.round(opacity * 100)}% opacity` : color.color;
  const flair = color.isModified === true ? ' (modified)' : color.isCustom === true ? ' (custom)' : '';
  return {
    name: color.label,
    desc: hexText,
    render: (setting) => {
      // Re-renders reuse the row element and re-invoke render (the framework
      // only resets controlEl), so anything added outside controlEl must be
      // cleared first or it accumulates.
      setting.settingEl.querySelectorAll(':scope > .windrose-setting-color-swatch').forEach(n => n.remove());
      setting.nameEl.querySelectorAll('.windrose-color-row-modified').forEach(n => n.remove());
      const swatch = createDiv({ cls: 'windrose-setting-color-swatch' });
      swatch.style.backgroundColor = color.color;
      swatch.style.opacity = String(opacity);
      setting.settingEl.prepend(swatch);
      if (flair !== '') {
        setting.nameEl.createSpan({ text: flair, cls: 'windrose-color-row-modified' });
      }
      setting.addExtraButton(btn => btn
        .setIcon('pencil')
        .setTooltip('Edit color')
        .onClick(() => {
          new ColorEditModal(tab.app, tab.plugin, color, () => saveAndRebuild(tab)).open();
        }));
      if (color.isBuiltIn === true) {
        setting.addExtraButton(btn => btn
          .setIcon(isHidden ? 'eye' : 'eye-off')
          .setTooltip(isHidden ? 'Show color' : 'Hide color')
          .onClick(() => {
            const overrides = tab.plugin.settings.colorPaletteOverrides ??= {};
            overrides[color.id] ??= {};
            overrides[color.id].hidden = !isHidden;
            // Clean up an override that only says "not hidden"
            if (Object.keys(overrides[color.id]).length === 1 && overrides[color.id].hidden !== true) {
              delete overrides[color.id];
            }
            saveAndRebuild(tab);
          }));
        if (color.isModified === true) {
          setting.addExtraButton(btn => btn
            .setIcon('rotate-ccw')
            .setTooltip('Reset to default')
            .onClick(() => {
              if (tab.plugin.settings.colorPaletteOverrides) {
                delete tab.plugin.settings.colorPaletteOverrides[color.id];
              }
              saveAndRebuild(tab);
            }));
        }
      }
      if (color.isCustom === true) {
        setting.addExtraButton(btn => btn
          .setIcon('trash-2')
          .setTooltip('Delete color')
          .onClick(() => {
            tab.plugin.settings.customPaletteColors = (tab.plugin.settings.customPaletteColors ?? []).filter(c => c.id !== color.id);
            saveAndRebuild(tab);
          }));
      }
    }
  };
}

function buildColorPaletteSections(tab: SettingsTabThis): SettingDefinitionItem[] {
  const settingsRecord = tab.plugin.settings as unknown as Record<string, unknown>;
  const resolvedColors = ColorHelpers.getResolved(settingsRecord);
  const hiddenColors = ColorHelpers.getHidden(settingsRecord);
  const visibleColors = resolvedColors.filter(c => !hiddenColors.has(c.id));
  const hiddenBuiltIns = BUILT_IN_COLORS.filter(c => hiddenColors.has(c.id));

  const sections: SettingDefinitionItem[] = [{
    // No onDelete/onReorder: built-ins are hidden rather than deleted, so
    // rows carry their own edit/hide/reset/delete buttons and the list is
    // only used for its addItem affordance.
    type: 'list',
    heading: 'Color palette',
    addItem: {
      name: 'Add color',
      action: () => {
        new ColorEditModal(tab.app, tab.plugin, null, () => saveAndRebuild(tab)).open();
      }
    },
    items: [
      infoItem('The colors offered when you paint cells or color objects. Edit or hide a built-in color, or add your own.'),
      ...dedupeRowNames(visibleColors.map(c => colorRow(tab, c as unknown as DisplayColor, false)))
    ]
  }];

  if (hiddenBuiltIns.length > 0) {
    sections.push({
      // A list like the palette above, so hidden rows line up with visible ones.
      type: 'list',
      heading: 'Hidden colors',
      items: hiddenBuiltIns.map(c => {
        const override = tab.plugin.settings.colorPaletteOverrides?.[c.id];
        // Hiding alone is not a modification; only edited fields are.
        const edited = override != null && Object.keys(override).some(k => k !== 'hidden');
        const display: DisplayColor = override
          ? { ...c, ...override, isBuiltIn: true, isModified: edited }
          : { ...c, isBuiltIn: true };
        return colorRow(tab, display, true);
      })
    });
  }

  sections.push({
    type: 'group',
    items: [{
      name: 'Reset palette',
      desc: 'Returns every built-in color to its default, shows hidden colors again, and deletes your custom colors.',
      action: () => {
        void (async () => {
          if (await new ConfirmModal(tab.app, {
              message: 'Reset the color palette? Built-in colors return to their defaults, hidden colors are shown again, and your custom colors are deleted. This cannot be undone.',
              confirmText: 'Reset palette',
              isDestructive: true
            }).openAndGetValue()) {
            tab.plugin.settings.colorPaletteOverrides = {};
            tab.plugin.settings.customPaletteColors = [];
            saveAndRebuild(tab);
          }
        })();
      }
    }]
  });

  return sections;
}

// --- Travel packs ---

/** Summarize a pack's contents for its list row */
function packSummary(pack: TravelPack): string {
  const parts = [
    `${pack.modes.length} ${pack.modes.length === 1 ? 'travel mode' : 'travel modes'}`,
    `${pack.terrains.length} ${pack.terrains.length === 1 ? 'terrain' : 'terrains'}`,
    `${pack.units.length} ${pack.units.length === 1 ? 'unit' : 'units'}`,
    `${pack.allowances.length} ${pack.allowances.length === 1 ? 'day length' : 'day lengths'}`,
  ];
  const summary = parts.join(', ');
  return pack.description != null && pack.description !== ''
    ? `${pack.description} (${summary})`
    : summary;
}

/** Vault-safe filename slug from a pack name */
function packSlug(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug === '' ? 'pack' : slug;
}

async function importTravelPackFile(tab: SettingsTabThis, file: File): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    new Notice('Could not import the travel pack: the file is not valid JSON.');
    return;
  }

  const result = validateTravelPackImport(parsed);
  if (!result.valid || result.pack == null) {
    new Notice('Could not import the travel pack:\n' + result.errors.slice(0, 5).join('\n'), 10000);
    return;
  }

  const existing = (tab.plugin.settings.travelPacks ?? []).find(p => p.id === result.pack?.id);
  if (existing != null) {
    const confirmed = await new ConfirmModal(tab.app, {
      message: `You already have this travel pack, saved as "${existing.name}". Replace it with the imported "${result.pack.name}"? The saved version is overwritten.`,
      confirmText: 'Replace pack'
    }).openAndGetValue();
    if (!confirmed) return;
  }

  const packs = tab.plugin.settings.travelPacks ?? [];
  tab.plugin.settings.travelPacks = upsertTravelPack(packs, reassignClashingTravelIds(result.pack, packs));
  saveAndRebuild(tab);
  new Notice(`Imported travel pack "${result.pack.name}".`);
}

function travelPackRow(tab: SettingsTabThis, pack: TravelPack): SettingGroupItem {
  return {
    name: pack.name,
    // Plain text keeps the row searchable; render() lays it out
    desc: packSummary(pack),
    render: (setting) => {
      // The pack's description and the content summary on separate lines,
      // so a long description reads as a paragraph instead of running into
      // the counts. Rebuilt on every render, since re-renders reuse the row.
      setting.settingEl.addClass('windrose-travel-pack-list-row');
      if (pack.description != null && pack.description !== '') {
        setting.descEl.empty();
        setting.descEl.createDiv({ cls: 'windrose-travel-pack-row-description', text: pack.description });
        setting.descEl.createDiv({ cls: 'windrose-travel-pack-row-summary', text: packSummary({ ...pack, description: '' }) });
      }
      setting.addToggle(toggle => {
        toggle.setTooltip(pack.enabled ? 'Enabled: maps can use this pack' : 'Disabled: maps do not offer this pack');
        toggle.setValue(pack.enabled);
        toggle.onChange(async (enabled) => {
          tab.plugin.settings.travelPacks = setTravelPackEnabled(tab.plugin.settings.travelPacks ?? [], pack.id, enabled);
          tab.settingsChanged = true;
          await tab.plugin.saveSettings();
        });
      });
      setting.addExtraButton(btn => btn
        .setIcon('pencil')
        .setTooltip('Edit pack')
        .onClick(() => {
          new TravelPackEditModal(tab.app, tab.plugin, pack.id, () => saveAndRebuild(tab)).open();
        }));
      setting.addExtraButton(btn => btn
        .setIcon('download')
        .setTooltip('Export to file')
        .onClick(async () => {
          const current = (tab.plugin.settings.travelPacks ?? []).find(p => p.id === pack.id);
          if (!current) return;
          const base = `windrose-travel-pack-${packSlug(current.name)}`;
          let filename = `${base}.json`;
          if (tab.app.vault.getAbstractFileByPath(filename) != null) {
            filename = `${base}-${Date.now()}.json`;
          }
          try {
            await tab.app.vault.create(filename, serializeTravelPack(current));
            new Notice(`Exported to ${filename} in the vault root.`);
          } catch (e) {
            console.error('[Windrose] Travel pack export failed:', e);
            new Notice('Could not export the travel pack. See the developer console for details.');
          }
        }));
    }
  };
}

function buildTravelPackSections(tab: SettingsTabThis): SettingDefinitionItem[] {
  const measurementEnabled = (): boolean => isFeatureEnabled('measurement');
  const packs = tab.plugin.settings.travelPacks ?? [];
  return [
    {
      type: 'group',
      heading: 'Travel packs',
      visible: measurementEnabled,
      items: [
        infoItem('A travel pack holds the travel rules of one game system: distance units, how much each terrain speeds up or slows travel, travel modes, and day lengths (the hours of travel that count as one day). The measure tool and the beacon use enabled packs to work out travel times.')
      ]
    },
    {
      type: 'list',
      // A heading gives the list's + button a header row to sit in; without
      // one it floated alone between the description and the list.
      heading: 'Your travel packs',
      visible: measurementEnabled,
      emptyState: 'No travel packs yet. Create one here, import one from a file, or download one from the content library.',
      addItem: {
        name: 'New travel pack',
        action: () => {
          void (async () => {
            const pack = createTravelPack('New travel pack');
            tab.plugin.settings.travelPacks = upsertTravelPack(tab.plugin.settings.travelPacks ?? [], pack);
            tab.settingsChanged = true;
            await tab.plugin.saveSettings();
            tab.update();
            new TravelPackEditModal(tab.app, tab.plugin, pack.id, () => saveAndRebuild(tab), { isNew: true }).open();
          })();
        }
      },
      onDelete: (index) => {
        const pack = (tab.plugin.settings.travelPacks ?? [])[index] as TravelPack | undefined;
        if (pack == null) return;
        void (async () => {
          const confirmed = await new ConfirmModal(tab.app, {
            message: `Delete travel pack "${pack.name}"?\nMaps that use it go back to showing distance only. This cannot be undone.`,
            confirmText: 'Delete pack',
            isDestructive: true
          }).openAndGetValue();
          if (!confirmed) return;
          tab.plugin.settings.travelPacks = removeTravelPack(tab.plugin.settings.travelPacks ?? [], pack.id);
          saveAndRebuild(tab);
        })();
      },
      items: dedupeRowNames(packs.map(pack => travelPackRow(tab, pack)))
    },
    {
      type: 'group',
      visible: measurementEnabled,
      items: [
        {
          name: 'Import from file',
          desc: 'Adds a travel pack from a JSON file, such as one exported from another vault.',
          action: () => {
            // Settings opens in its own window (Obsidian 1.15). The input must
            // belong to that window's document: the file dialog then returns
            // focus there, so the confirm modal and notices (which open in
            // activeWindow) show in Settings instead of behind it.
            const input = tab.containerEl.win.createEl('input', { type: 'file' });
            input.accept = '.json';
            input.addEventListener('change', () => {
              const file = input.files?.[0];
              if (!file) return;
              void importTravelPackFile(tab, file);
            });
            input.click();
          }
        },
        {
          name: 'Browse travel packs',
          desc: 'Download ready-made travel packs from the content library, the online list of downloadable packs.',
          action: () => {
            new ContentPackBrowserModal(tab.app, tab.plugin, 'travel-pack', () => saveAndRebuild(tab)).open();
          }
        }
      ]
    }
  ];
}

// --- Tile sets ---

function normalizeFolder(folder: string): string {
  return folder.trim().replace(/\/+$/, '');
}

/** Shard file count and total size for a bundled folder (list + stat; no bytes read). */
async function statBundleShards(tab: SettingsTabThis, folder: string): Promise<{ count: number; bytes: number }> {
  const adapter = tab.app.vault.adapter;
  let files: string[] = [];
  try {
    files = (await adapter.list(`${folder}/${SHARDS_DIR}`)).files.filter(f => f.endsWith(SHARD_EXT));
  } catch {
    return { count: 0, bytes: 0 };
  }
  const sizes = await Promise.all(files.map(async f => {
    try { return (await adapter.stat(f))?.size ?? 0; } catch { return 0; }
  }));
  return { count: files.length, bytes: sizes.reduce((a, b) => a + b, 0) };
}

/**
 * Status line under a tile folder row, recomputed on every bundle registry
 * change. The loose count reuses the Preview scan (scanTilesetFolder), which
 * also mounts the folder; it runs at most once per folder value, because a
 * mount bumps the registry and a per-bump rescan would loop. Shard stats are
 * keyed on state + entry count, so unrelated bumps reuse them.
 */
interface BundleBadgeView {
  folder: string;
  state: BundleState | null;
  reason?: string;
  looseFiles: number | null;
  /** Unreferenced bundle files (desktop, mounted only); null while unknown. */
  orphans?: BundleOrphan[] | null;
}

function attachBundleBadge(
  tab: SettingsTabThis,
  descEl: HTMLElement,
  initialFolder: string,
  onUpdate?: (view: BundleBadgeView) => void,
): { setFolder: (folder: string) => void; recheck: () => void; dispose: () => void } {
  const badgeEl = descEl.createDiv({ cls: 'windrose-tileset-bundle-badge' });
  let folder = normalizeFolder(initialFolder);
  let generation = 0;
  let scanStarted = false;
  let looseFiles: number | null = null;
  let shardKey = '';
  let shards: { count: number; bytes: number } | null = null;
  let orphans: BundleOrphan[] | null = null;
  let disposed = false;

  const refresh = (): void => {
    if (disposed) return;
    if (folder === '') { badgeEl.setText(''); onUpdate?.({ folder, state: null, reason: '', looseFiles: null, orphans: null }); return; }
    const info = getBundleStateInfo(folder);
    const gen = generation;
    // While the folder is a bundle the loose count is meaningless; re-arm the
    // scan so an Unbundle in this settings session shows "Loose: N files"
    // again instead of staying on "Checking folder…".
    // An `index-missing` folder is counted too: loose images there mean a
    // "Bundle folder" run stopped early (resumable); none means the index has
    // not synced to this device yet.
    const countLoose = info == null || info.state === 'loose'
      || (info.state === 'not-on-device' && info.reason === 'index-missing');
    if (!countLoose) {
      scanStarted = false;
      looseFiles = null;
    }
    if (!scanStarted && countLoose) {
      scanStarted = true;
      void scanTilesetFolder(tab.app, folder).then(tiles => {
        if (gen !== generation) return;
        looseFiles = tiles.length;
        refresh();
      }, () => { /* the scan already reports its own failures */ });
    }
    let tiles = 0;
    if (info != null && (info.state === 'mounted' || info.state === 'partial')) {
      tiles = entriesFor(folder).entries.length;
      // The segment set is part of the key: Compact and Clean up change the
      // shard files on disk without changing the state or the tile count.
      const key = `${info.state}:${tiles}:${getBundleSegments(folder).map(s => s.hash).join(',')}`;
      if (key !== shardKey) {
        shardKey = key;
        shards = null;
        orphans = null;
        void statBundleShards(tab, folder).then(result => {
          if (gen !== generation || key !== shardKey) return;
          shards = result;
          refresh();
        });
        // Lazy and cheap (list + stat), desktop only: drives the "Clean up" button.
        if (Platform.isDesktopApp && !Platform.isMobile && info.state === 'mounted') {
          void listBundleOrphans(tab.app, folder).then(result => {
            if (gen !== generation || key !== shardKey) return;
            orphans = result;
            refresh();
          }, () => { /* leave the button hidden */ });
        }
      }
    } else {
      orphans = null;
    }
    const writing = isBundleWriteInProgress(folder);
    const modes = getBundleModes(folder);
    badgeEl.setText(formatBundleBadge(info, { looseFiles, tiles, shards, writing, modes }));
    badgeEl.toggleClass('is-problem', isBundleBadgeProblem(info, writing));
    onUpdate?.({ folder, state: info?.state ?? null, reason: info?.reason ?? '', looseFiles, orphans });
  };

  const unsubscribe = subscribeBundleRegistry(refresh);
  refresh();
  return {
    setFolder: (next: string) => {
      const normalized = normalizeFolder(next);
      if (normalized === folder) return;
      folder = normalized;
      generation++;
      scanStarted = false;
      looseFiles = null;
      shardKey = '';
      shards = null;
      orphans = null;
      refresh();
    },
    recheck: () => {
      shardKey = '';
      refresh();
    },
    dispose: () => { disposed = true; unsubscribe(); },
  };
}

/**
 * "Bundle folder": confirm, bundle the loose folder in place with progress in
 * a Notice, then report the counts. The badge refreshes from the registry
 * bumps of the mount and remount.
 */
async function runBundleFolderAction(tab: SettingsTabThis, folder: string, files: number | null): Promise<void> {
  const confirmed = await new ConfirmModal(tab.app, {
    message: bundleFolderConfirmMessage(files),
    confirmText: 'Bundle folder',
    cancelText: 'Cancel',
  }).openAndGetValue();
  if (!confirmed) return;
  const progress = new Notice(`Bundling ${folder}…`, 0);
  try {
    const result = await bundleFolderInPlace(tab.app, folder, {
      onProgress: (done, total) => progress.setMessage(`Bundling ${folder}: ${done} of ${total} files…`),
    });
    progress.hide();
    new Notice(formatBundleFolderResult(result), 10_000);
  } catch (err) {
    progress.hide();
    console.error('[Windrose] Bundling the tile folder failed:', folder, err);
    new Notice(`Could not bundle ${folder}: ${(err as Error)?.message ?? String(err)}`);
  }
}

/**
 * "Compact bundle": refuse up front (trash deletes permanently, not exact,
 * a write in flight), confirm, compact with progress in a Notice, report.
 */
async function runCompactBundleAction(tab: SettingsTabThis, folder: string): Promise<void> {
  const refusal = compactBundleRefusal(tab.app, folder);
  if (refusal != null) { new Notice(refusal, 10_000); return; }
  const confirmed = await new ConfirmModal(tab.app, {
    message: compactBundleConfirmMessage(folder),
    confirmText: 'Compact bundle',
    cancelText: 'Cancel',
  }).openAndGetValue();
  if (!confirmed) return;
  const progress = new Notice(`Compacting ${folder}…`, 0);
  try {
    const result = await compactExistingBundle(tab.app, folder, {
      onProgress: (done, total, phase) => progress.setMessage(`Compacting ${folder}: ${phase === 'retiring' ? 'removing old files' : phase} ${done} of ${total}…`),
    });
    progress.hide();
    new Notice(formatCompactBundleResult(result), 10_000);
  } catch (err) {
    progress.hide();
    console.error('[Windrose] Compacting the tile bundle failed:', folder, err);
    new Notice(`Could not compact ${folder}: ${(err as Error)?.message ?? String(err)}. The exact copy is still in use, so every tile still works.`);
  }
}

/**
 * "Unbundle": refuse up front (not mounted, a write in flight), confirm,
 * export with progress in a Notice, report.
 */
async function runUnbundleAction(tab: SettingsTabThis, folder: string): Promise<void> {
  const refusal = unbundleRefusal(tab.app, folder);
  if (refusal != null) { new Notice(refusal, 10_000); return; }
  const confirmed = await new ConfirmModal(tab.app, {
    message: unbundleConfirmMessage(entriesFor(folder).entries.length, getBundleModes(folder).includes('compact')),
    confirmText: 'Unbundle',
    cancelText: 'Cancel',
  }).openAndGetValue();
  if (!confirmed) return;
  const progress = new Notice(`Unbundling ${folder}…`, 0);
  try {
    const result = await unbundleFolder(tab.app, folder, {
      onProgress: (done, total) => progress.setMessage(`Unbundling ${folder}: ${done} of ${total} images…`),
    });
    progress.hide();
    new Notice(formatUnbundleResult(result), 10_000);
  } catch (err) {
    progress.hide();
    console.error('[Windrose] Unbundling the tile bundle failed:', folder, err);
    new Notice(`Could not unbundle ${folder}: ${(err as Error)?.message ?? String(err)}. The bundle is still in use, so every tile still works.`);
  }
}

/** "Clean up": confirm with counts, trash the unused bundle files older than 7 days, report. */
async function runCleanupAction(tab: SettingsTabThis, folder: string, onDone: () => void): Promise<void> {
  const { old, young } = partitionOrphans(await listBundleOrphans(tab.app, folder));
  if (old.length === 0 && young.length === 0) { onDone(); return; }
  const confirmed = await new ConfirmModal(tab.app, {
    message: cleanupConfirmMessage(old, young),
    confirmText: 'Clean up',
    cancelText: 'Cancel',
  }).openAndGetValue();
  if (!confirmed) return;
  try {
    new Notice(formatCleanupResult(await cleanupBundleOrphans(tab.app, folder)), 10_000);
  } catch (err) {
    console.error('[Windrose] Cleaning up the tile bundle failed:', folder, err);
    new Notice(`Could not clean up ${folder}: ${(err as Error)?.message ?? String(err)}`);
  } finally {
    onDone();
  }
}

/** A Dungeondraft pack folder (where the importer writes a pack's bundle). */
function isDdPackFolder(folder: string): boolean {
  return folder.includes('/dungeondraft-packs/');
}

/**
 * "Restore classification": read the picked .dungeondraft_pack (directory,
 * pack.json, tags, wall sidecars only), refuse a different pack, confirm,
 * then rerun the import's classification steps over the bundle's tiles.
 */
async function runRestoreClassificationAction(tab: SettingsTabThis, folder: string, file: File): Promise<void> {
  let progress: Notice | null = new Notice(`Reading ${file.name}…`, 0);
  try {
    const source = new FilePckSource(file);
    const archive = await parsePck(source);
    const result = await restoreDdClassification(tab.app, folder, source, archive, {
      confirm: async ({ packName, matched, total }) => {
        progress?.hide();
        progress = null;
        const ok = await new ConfirmModal(tab.app, {
          message: `Restore the tile details of ${matched} of ${total} tiles in ${folder} from "${packName}"?\n` +
            'Tags, Dungeondraft tile types (such as wall, path, or door), wall colors, and wall end caps are read from the pack file. ' +
            'Each tile is put back in the stratum (terrain, structure, props, or decoration) that the import suggests, which replaces its current stratum. ' +
            'The strata picked in the import wizard were not saved, so they cannot be recovered.',
          confirmText: 'Restore tile details',
          cancelText: 'Cancel',
        }).openAndGetValue();
        if (ok) progress = new Notice(`Restoring tile details in ${folder}…`, 0);
        return ok;
      },
      onStage: stage => progress?.setMessage(stage === 'scan'
        ? `Restoring tile details in ${folder}: scanning tiles…`
        : `Restoring tile details in ${folder}…`),
    });
    progress?.hide();
    if (result.declined === true) return;
    if (result.error != null || result.stats == null) {
      new Notice(`Could not restore tile details. ${result.error ?? 'There was nothing to restore.'} Nothing was changed.`, 10_000);
      return;
    }
    const s = result.stats;
    const missing = result.unmatched.length > 0
      ? `\n${result.unmatched.length} ${result.unmatched.length === 1 ? 'image in the pack has' : 'images in the pack have'} no matching tile in this folder. See the developer console for details.`
      : '';
    new Notice(
      `Restored tile details for ${result.matched} tiles from "${result.packName}". ` +
      `Tags: ${s.tagged}. Dungeondraft tile types: ${s.sourceTypes}. Strata (as the import suggests): ${s.tiers}. ` +
      `Wall colors: ${s.wallColors}. Wall end caps: ${s.endCapLinks}. Images scanned: ${s.detection.scanned}.${missing}`,
      12_000,
    );
  } catch (err) {
    progress?.hide();
    console.error('[Windrose] Restoring the tile classification failed:', folder, err);
    new Notice(`Could not restore tile details in ${folder}: ${(err as Error)?.message ?? String(err)}`);
  }
}

function tilesetFolderRow(tab: SettingsTabThis, folderPath: string, index: number): SettingGroupItem {
  return {
    name: `Tile set ${index + 1}`,
    render: (setting) => {
      setting.settingEl.addClass('windrose-tileset-folder-row');
      let detectTimer: number | undefined;
      // Desktop only: bundling holds a 4 MiB shard plus a full image in memory
      // and rewrites the folder; mobile never shows the action.
      let bundleBtn: HTMLButtonElement | null = null;
      let view: BundleBadgeView = { folder: '', state: null, looseFiles: null };
      let running = false;
      let compactBtn: HTMLButtonElement | null = null;
      let compacting = false;
      let unbundleBtn: HTMLButtonElement | null = null;
      let unbundling = false;
      let cleanupBtn: HTMLButtonElement | null = null;
      let cleaning = false;
      let restoreBtn: ExtraButtonComponent | null = null;
      let restoring = false;
      const syncBundleButton = (): void => {
        if (restoreBtn != null) {
          const bundled = view.state === 'mounted' || view.state === 'partial';
          restoreBtn.extraSettingsEl.toggle((view.folder !== '' && bundled && isDdPackFolder(view.folder)) || restoring);
          restoreBtn.setDisabled(restoring || isBundleWriteInProgress(view.folder));
        }
        const anyRun = compacting || running || unbundling || cleaning || isBundleWriteInProgress(view.folder);
        const mounted = view.folder !== '' && view.state === 'mounted';
        if (unbundleBtn != null) {
          unbundleBtn.toggle(mounted || unbundling);
          unbundleBtn.disabled = anyRun;
        }
        if (cleanupBtn != null) {
          cleanupBtn.toggle((mounted && (view.orphans?.length ?? 0) > 0) || cleaning);
          cleanupBtn.disabled = anyRun;
        }
        if (compactBtn != null) {
          const busy = anyRun;
          const exact = view.folder !== '' && view.state === 'mounted' && getBundleModes(view.folder).includes('exact');
          compactBtn.toggle(exact || compacting);
          compactBtn.disabled = busy;
        }
        if (bundleBtn == null) return;
        const writing = isBundleWriteInProgress(view.folder);
        const offerLoose = view.folder !== '' && view.state === 'loose' && (view.looseFiles ?? 0) > 0;
        // An interrupted run (marker and shards, no index) can be finished by running again.
        // Only with loose images left to bundle; bare shards are a Sync delay.
        const resume = view.folder !== '' && view.state === 'not-on-device' && view.reason === 'index-missing' && !writing
          && (view.looseFiles ?? 0) > 0;
        bundleBtn.setText(resume ? 'Resume bundling' : 'Bundle folder');
        bundleBtn.toggle(offerLoose || resume || running);
        bundleBtn.disabled = running || writing;
      };
      const badge = attachBundleBadge(tab, setting.descEl, folderPath, next => {
        view = next;
        syncBundleButton();
      });
      // Platform.isMobile too: a tablet or phone layout on a desktop build
      // (emulateMobile) would only get a refusal notice from these actions.
      if (Platform.isDesktopApp && !Platform.isMobile) {
        setting.addButton(btn => {
          bundleBtn = btn.buttonEl;
          btn.setButtonText('Bundle folder')
            .setTooltip('Pack the images in this folder into a tile bundle: a few large files in the same folder, in place of many small ones')
            .onClick(() => {
              if (running || view.folder === '') return;
              if (view.looseFiles == null && view.reason !== 'index-missing') return;
              running = true;
              syncBundleButton();
              void runBundleFolderAction(tab, view.folder, view.looseFiles).finally(() => {
                running = false;
                syncBundleButton();
              });
            });
        });
        setting.addButton(btn => {
          compactBtn = btn.buttonEl;
          btn.setButtonText('Compact bundle')
            .setTooltip('Shrink this bundle by re-encoding its large images in a smaller format. The exact copies go to the trash.')
            .onClick(() => {
              if (compacting || running || view.folder === '') return;
              compacting = true;
              syncBundleButton();
              void runCompactBundleAction(tab, view.folder).finally(() => {
                compacting = false;
                syncBundleButton();
              });
            });
        });
        setting.addButton(btn => {
          unbundleBtn = btn.buttonEl;
          btn.setButtonText('Unbundle')
            .setTooltip('Write the images in this bundle back to the folder as loose (separate) files')
            .onClick(() => {
              if (unbundling || compacting || running || cleaning || view.folder === '') return;
              unbundling = true;
              syncBundleButton();
              void runUnbundleAction(tab, view.folder).finally(() => {
                unbundling = false;
                syncBundleButton();
              });
            });
        });
        setting.addButton(btn => {
          cleanupBtn = btn.buttonEl;
          btn.setButtonText('Clean up')
            .setTooltip('Move bundle files that are no longer in use to the trash')
            .onClick(() => {
              if (cleaning || unbundling || compacting || running || view.folder === '') return;
              cleaning = true;
              syncBundleButton();
              void runCleanupAction(tab, view.folder, () => badge.recheck()).finally(() => {
                cleaning = false;
                syncBundleButton();
              });
            });
        });
        syncBundleButton();
      }
      // Every platform: reads byte ranges of the picked file and writes only
      // tile metadata. An icon: the row's folder field is already narrow.
      setting.addExtraButton(btn => {
        restoreBtn = btn;
        btn.setIcon('archive-restore')
          .setTooltip('Restore tile details (tags, strata, and wall settings) from the original .dungeondraft_pack file')
          .onClick(() => {
            if (restoring || view.folder === '') return;
            const folder = view.folder;
            const input = createEl('input', { type: 'file' });
            input.accept = '.dungeondraft_pack';
            input.addEventListener('change', () => {
              const file = input.files?.[0];
              if (!file) return;
              restoring = true;
              syncBundleButton();
              void runRestoreClassificationAction(tab, folder, file).finally(() => {
                restoring = false;
                syncBundleButton();
              });
            });
            input.click();
          });
      });
      syncBundleButton();
      setting.addSearch(search => {
        new FolderSuggest(tab.app, search.inputEl);
        search
          .setPlaceholder('Assets/tiles/baumgart')
          .setValue(folderPath)
          .onChange(async (value: string) => {
            const updated = [...(tab.plugin.settings.tilesetFolders ?? [])];
            updated[index] = value.trim();
            tab.plugin.settings.tilesetFolders = updated;
            tab.settingsChanged = true;
            await tab.plugin.saveSettings();
            // Debounced auto-detection once the path settles — the folder
            // set's "import moment" (scanTilesetFolder no-ops on non-folders).
            if (detectTimer != null) window.clearTimeout(detectTimer);
            detectTimer = window.setTimeout(() => {
              void runFolderDetection(tab.app, value);
              badge.setFolder(value);
            }, FOLDER_DETECT_DEBOUNCE_MS);
          });
      });
      // Drop a pending detection if the row is torn down mid-debounce
      return () => {
        if (detectTimer != null) window.clearTimeout(detectTimer);
        badge.dispose();
      };
    }
  };
}

function buildTilesetSections(tab: SettingsTabThis): SettingDefinitionItem[] {
  const tilesEnabled = (): boolean => isFeatureEnabled('tiles');
  const folders = tab.plugin.settings.tilesetFolders ?? [];
  const sections: SettingDefinitionItem[] = [
    {
      type: 'group',
      heading: 'Tile sets',
      visible: tilesEnabled,
      items: [
        infoItem('A tile set is a vault folder of tile images that every map can use. Its subfolders become the categories in the tile browser. Select Add tiles to import a Dungeondraft pack (a .dungeondraft_pack file) or a folder of images. The import sorts the tiles into the four strata that Windrose stacks them in (terrain at the bottom, then structures, props, and decoration) and suggests tags.')
      ]
    },
    {
      type: 'list',
      // A heading gives the list's + button a header row to sit in.
      heading: 'Your tile sets',
      visible: tilesEnabled,
      emptyState: 'No tile sets yet. Select Add tiles to import a Dungeondraft pack or a folder of images.',
      addItem: {
        name: 'Add tiles',
        action: () => {
          const pluginLike = { app: tab.app, settings: tab.plugin.settings, saveSettings: () => tab.plugin.saveSettings() };
          new AddTilesModal(tab.app, pluginLike, () => saveAndRebuild(tab)).open();
        }
      },
      onDelete: (index) => {
        const folder = (tab.plugin.settings.tilesetFolders ?? [])[index];
        if (folder == null) return;
        const pack = (tab.plugin.settings.installedContentPacks ?? []).find(p => p.vaultPath === folder)?.name;
        const label = pack != null ? `"${pack}" (${folder})` : `"${folder}"`;
        void (async () => {
          const confirmed = await new ConfirmModal(tab.app, {
            message: `Remove the tile set ${label} from Windrose?\n` +
              'Its files stay in the vault. Maps that use its tiles show placeholders in their place until you add the folder again.',
            confirmText: 'Remove tile set',
            isDestructive: true
          }).openAndGetValue();
          if (!confirmed) return;
          // Re-find by value: the list may have changed while the dialog was open.
          const current = tab.plugin.settings.tilesetFolders ?? [];
          const at = current[index] === folder ? index : current.indexOf(folder);
          if (at < 0) return;
          const updated = [...current];
          updated.splice(at, 1);
          tab.plugin.settings.tilesetFolders = updated;
          saveAndRebuild(tab);
        })();
      },
      items: folders.map((path, i) => tilesetFolderRow(tab, path, i))
    }
  ];

  if (folders.length > 0) {
    sections.push({
      type: 'group',
      visible: tilesEnabled,
      items: [{
        name: 'Count tiles',
        desc: 'Scans each tile set folder and shows how many tiles Windrose finds in it.',
        action: () => {
          void (async () => {
            let totalTiles = 0;
            const results: string[] = [];
            for (const folder of tab.plugin.settings.tilesetFolders ?? []) {
              if (!folder) continue;
              const normalizedFolder = folder.endsWith('/') ? folder.slice(0, -1) : folder;
              // Folder-scoped walk (loose images unioned with any mounted
              // bundle's entries), not a whole-vault getFiles() pass.
              const tiles = await scanTilesetFolder(tab.app, normalizedFolder);
              const bundle = entriesFor(normalizedFolder);
              let line = folder + ': ' + tiles.length + (tiles.length === 1 ? ' tile' : ' tiles');
              if (bundle.state === 'mounted' || bundle.state === 'partial') {
                line += ' (' + bundle.entries.length + ' in a tile bundle' + (bundle.state === 'partial' ? ', some could not be read' : '') + ')';
              } else if (isBundleFailureState(bundle.state)) {
                line += ' (tile bundle could not be loaded: ' + bundleFailureLabel(bundle.state) + ')';
              }
              totalTiles += tiles.length;
              results.push(line);
            }
            new Notice(results.join('\n') + '\nTotal tiles: ' + totalTiles);
          })();
        }
      }]
    });
  }

  return sections;
}

export { buildColorPaletteSections, buildTravelPackSections, buildTilesetSections, packSummary, packSlug, infoItem, dedupeRowNames, saveAndRebuild };
