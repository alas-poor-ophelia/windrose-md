import type { MapData, Region, SubHexMapData } from '#types/core/map.types';
import type { MapDataUpdater } from '#types/hooks/mapData.types';
import type { App } from 'obsidian';

import { useEffect, useRef } from 'preact/hooks';
import { Menu, Notice } from 'obsidian';
import type { MenuItem } from 'obsidian';
import { openNativeNoteLinkModal } from '../../components/modals/NoteLinkModal';
import { addWeatherZoneMenuItems } from '../../weather/weatherRegionMenu';
import { ConfirmModal } from '../../settings/modals/ConfirmModal';
import { isFeatureEnabled } from '../../core/featureFlags';
import { DEFAULTS } from '../../core/dmtConstants';
import { calculateFitZoom } from '../../geometry/core/hexMeasurements';
import { hexCellLabel } from '../../geometry/core/offsetCoordinates';
import type { HexContextMenuDetail } from '../../core/windroseEvents';
import { isForeignInstanceEvent } from '../../core/windroseEvents';
import { getActiveLayer, updateActiveLayer } from '../../persistence/layerAccessor';
import { isHexCell } from '../../geometry/core/cellAccessor';
import { getSettings } from '../../core/settingsAccessor';
import { terrainLabelFor, terrainTypesFor } from '../../generation/hexTerrainCatalog';
import { terrainTiles, withHexTerrain } from '../../generation/hexWorldGenerator';
import { buildTileTagLookup } from '../../generation/tileTagLookup';
import { TerrainPickerModal } from '../../components/modals/TerrainPickerModal';

interface UseHexContextMenuOptions {
  app: App;
  mapData: MapData | null;
  /** Root map id (the embed block always references the root map). */
  mapId?: string;
  /** Per-mount instance id — gates the context-menu event (fail-open). */
  instanceId?: string;
  /** Current drill-down path ('/'-joined hexKeys), null/undefined at root. */
  subHexPath?: string | null;
  enterSubHex: (q: number, r: number, viewOverride?: { zoom: number; center: { x: number; y: number } }, opts?: { overrideIsFit?: boolean }) => void;
  /** Active-level updater — sub-hex deletion writes through it to root. */
  updateMapData: MapDataUpdater;
  handleRegionsChange: (regions: Region[]) => void;
  /** This map block's root element: the listener binds to ITS document (popout-safe). */
  containerRef?: { current: HTMLElement | null };
}

/**
 * Tally a sub-hex map's contents across its ENTIRE subtree (the entry is
 * recursive, so deleting it removes every descendant too) — the confirm
 * dialog itemizes what the user is about to lose.
 * Ladder: counts level 0 on purpose; legacy sub-hex trees never carry rungs.
 */
function summarizeSubHexTree(subHex: SubHexMapData): {
  cells: number; curves: number; tiles: number; objects: number; labels: number; nested: number;
} {
  const total = { cells: 0, curves: 0, tiles: 0, objects: 0, labels: 0, nested: 0 };
  const walk = (map: MapData): void => {
    for (const layer of map.layers ?? []) {
      total.cells += layer.cells.length;
      total.curves += layer.curves.length;
      total.objects += layer.objects.length;
      total.labels += layer.textLabels.length;
      total.tiles += layer.tiles?.length ?? 0;
    }
    for (const child of Object.values(map.subHexMaps ?? {})) {
      total.nested += 1;
      walk(child.mapData);
    }
  };
  walk(subHex.mapData);
  return total;
}

function useHexContextMenu({
  app,
  mapData,
  mapId,
  instanceId,
  subHexPath,
  enterSubHex,
  updateMapData,
  handleRegionsChange,
  containerRef,
}: UseHexContextMenuOptions): void {
  // Latest props, for guards that fire after an async modal wait — the menu
  // and its onClick closures are frozen at menu-open time, but the delete
  // confirm can sit open across navigation or writes from another pane.
  const liveRef = useRef<{ mapData: MapData | null; subHexPath: string | null }>({
    mapData,
    subHexPath: subHexPath ?? null
  });
  liveRef.current = { mapData, subHexPath: subHexPath ?? null };

  useEffect(() => {
    // Popout-safe: the document that owns this map block, captured once per run.
    const doc = containerRef?.current?.ownerDocument ?? activeDocument;
    const handleHexContextMenu = (event: CustomEvent<HexContextMenuDetail>): void => {
      if (isForeignInstanceEvent(event.detail, instanceId)) return;
      if (!mapData || mapData.mapType !== 'hex') return;

      const { q, r, screenX, screenY, canvasSize } = event.detail;
      const hexKey = `${q},${r}`;
      const hasSubHex = mapData.subHexMaps != null && mapData.subHexMaps[hexKey] != null;
      const region = (mapData.regions ?? []).find((reg: Region) =>
        reg.hexes.some((h: { x: number; y: number }) => h.x === q && h.y === r)
      );

      const layerCells = getActiveLayer(mapData).cells.filter(isHexCell);
      const cell = layerCells.find(c => c.q === q && c.r === r);
      const terrain = cell ? terrainLabelFor(cell, getSettings().hexWorldTerrains) : null;
      // Offered on generated maps only: some hex there carries a terrain.
      const hasTerrains = terrain != null || layerCells.some(c => c.terrain != null);

      // A detail-levels map has no sub-maps (depth is the ladder), so a plain
      // hex has no menu: say why instead of showing nothing.
      if (mapData.lod !== undefined && !hasSubHex && !region && !hasTerrains) {
        new Notice('This map uses detail levels, so you cannot add sub-maps to it. Zoom in to add finer detail.');
        return;
      }

      const hexName = hexCellLabel(q, r, mapData.orientation ?? DEFAULTS.hexOrientation, mapData.settings?.coordinateDisplayMode, mapData.hexBounds?.maxRing);

      const menu = new Menu();

      if (hasTerrains) {
        menu.addItem((item: MenuItem) => {
          item.setTitle(terrain != null ? `Terrain: ${terrain}` : 'Set terrain…');
          item.setIcon('lucide-mountain');
          item.onClick(() => {
            new TerrainPickerModal(app, terrainTypesFor(getSettings().hexWorldTerrains), (type) => {
              void (async () => {
                // A colors-only map stays colors-only.
                const hasTiles = (getActiveLayer(liveRef.current.mapData ?? mapData).tiles ?? []).length > 0;
                const tiles = hasTiles ? terrainTiles(type, q, r, await buildTileTagLookup(app, getSettings())) : [];
                updateMapData(prev => {
                  const layer = getActiveLayer(prev);
                  const next = withHexTerrain(layer.cells.filter(isHexCell), layer.tiles ?? [], q, r, type, tiles);
                  return updateActiveLayer(prev, { cells: next.cells, tiles: next.tiles });
                });
              })();
            }).open();
          });
        });
        menu.addSeparator();
      }

      // Entering existing sub-hexes always works; creating new ones is
      // gated behind the subMaps feature. A map carrying `lod` never dives:
      // depth is the ladder (design 06, s19 item 2).
      if (mapData.lod === undefined && (hasSubHex || isFeatureEnabled('subMaps'))) {
        menu.addItem((item: MenuItem) => {
          item.setTitle(hasSubHex ? `Open sub-map at ${hexName}` : `Create sub-map at ${hexName}`);
          item.setIcon(hasSubHex ? 'lucide-arrow-down-right' : 'lucide-plus-circle');
          item.onClick(() => {
            // Open at a fit zoom computed against the LIVE canvas — the
            // sub-map's stored zoom was fit at creation-time canvas size and
            // opens over-zoomed in any smaller pane. No override without
            // canvas dims (falls back to the stored view).
            let viewOverride: { zoom: number; center: { x: number; y: number } } | undefined;
            if (canvasSize != null) {
              const subHex = mapData.subHexMaps?.[hexKey];
              const rings = subHex?.subdivisionRings ?? 7;
              const childHexSize = subHex?.mapData.hexSize ?? mapData.hexSize ?? DEFAULTS.hexSize;
              const orientation = mapData.orientation ?? DEFAULTS.hexOrientation;
              const childBounds = subHex?.mapData.hexBounds
                ?? { maxCol: rings * 2 + 1, maxRow: rings * 2 + 1, maxRing: rings };
              viewOverride = {
                zoom: calculateFitZoom(childHexSize, orientation, childBounds, canvasSize.width, canvasSize.height),
                center: { x: 0, y: 0 }
              };
            }
            enterSubHex(q, r, viewOverride, { overrideIsFit: true });
          });
        });
      }

      // Copy an embed block that opens this sub-map directly in a note
      if (hasSubHex && mapId != null && mapId !== '') {
        const path = subHexPath != null && subHexPath !== '' ? `${subHexPath}/${hexKey}` : hexKey;
        const subName = mapData.subHexMaps?.[hexKey]?.mapData?.name ?? '';
        menu.addItem((item: MenuItem) => {
          item.setTitle('Copy map block for this sub-map');
          item.setIcon('lucide-copy');
          item.onClick(() => {
            const block = [
              '```windrose-map',
              `id: ${mapId}`,
              `name: ${subName}`,
              'type: hex',
              `subhex: ${path}`,
              '```'
            ].join('\n');
            void navigator.clipboard.writeText(block);
            new Notice('Copied a map block for this sub-map. Paste it into a note to embed the sub-map there.');
          });
        });
      }

      // Delete the sub-hex map (and its whole nested subtree). Only offered
      // from OUTSIDE the target — the clicked hex belongs to the active map,
      // so the target is never on the drill stack and can't be resurrected
      // by a later exit-merge. Sub-hex structure lives outside layer history:
      // no undo, so the destructive confirm is mandatory.
      if (hasSubHex) {
        menu.addItem((item: MenuItem) => {
          item.setTitle(`Delete sub-map at ${hexName}…`);
          item.setIcon('lucide-trash-2');
          item.setWarning(true);
          item.onClick(() => {
            void (async () => {
              const subHex = mapData.subHexMaps?.[hexKey];
              if (subHex == null) return;
              const s = summarizeSubHexTree(subHex);
              const parts: string[] = [];
              if (s.cells > 0) parts.push(`${s.cells} painted ${s.cells === 1 ? 'hex' : 'hexes'}`);
              if (s.curves > 0) parts.push(`${s.curves} shape${s.curves === 1 ? '' : 's'}`);
              if (s.tiles > 0) parts.push(`${s.tiles} tile${s.tiles === 1 ? '' : 's'}`);
              if (s.objects > 0) parts.push(`${s.objects} object${s.objects === 1 ? '' : 's'}`);
              if (s.labels > 0) parts.push(`${s.labels} text label${s.labels === 1 ? '' : 's'}`);
              if (s.nested > 0) parts.push(`${s.nested} ${s.nested === 1 ? 'sub-map' : 'sub-maps'} of its own`);
              const contents = parts.length > 0 ? `Contents: ${parts.join(', ')}.` : 'It is empty.';
              const confirmed = await new ConfirmModal(app, {
                message: `Delete the sub-map at ${hexName}?\n${contents}\nThis cannot be undone. Links to this sub-map will open its parent map instead.`,
                confirmText: 'Delete sub-map',
                isDestructive: true
              }).openAndGetValue();
              if (!confirmed) return;
              // The confirm wait is an async gap under user control. If the
              // active level changed meanwhile (navigation slipped past the
              // modal) the captured updater targets a DIFFERENT map that may
              // hold the same hexKey — and if another pane already removed
              // the entry, "deleted" would be a lie. Re-check against the
              // live props before committing; there is no undo for this.
              const live = liveRef.current;
              if (live.subHexPath !== (subHexPath ?? null) || live.mapData?.subHexMaps?.[hexKey] == null) {
                new Notice('The map changed while the dialog was open, so nothing was deleted.');
                return;
              }
              updateMapData(prev => {
                if (prev.subHexMaps?.[hexKey] == null) return prev;
                const remaining = { ...prev.subHexMaps };
                delete remaining[hexKey];
                return { ...prev, subHexMaps: remaining };
              });
              new Notice(`Deleted the sub-map at ${hexName}.`);
            })();
          });
        });
      }

      if (region) {
        menu.addSeparator();

        menu.addItem((item: MenuItem) => {
          item.setTitle(`Edit region: ${region.name}`);
          item.setIcon('lucide-pencil');
          item.onClick(() => {
            doc.dispatchEvent(new CustomEvent('windrose:edit-region', { detail: { regionId: region.id, instanceId } }));
          });
        });

        menu.addItem((item: MenuItem) => {
          item.setTitle(region.visible ? 'Hide region' : 'Show region');
          item.setIcon(region.visible ? 'lucide-eye-off' : 'lucide-eye');
          item.onClick(() => {
            const updated = (mapData.regions ?? []).map((r: Region) =>
              r.id === region.id ? { ...r, visible: !r.visible } : r
            );
            handleRegionsChange(updated);
          });
        });

        if (region.linkedNote != null && region.linkedNote !== '') {
          const notePath = region.linkedNote;
          menu.addItem((item: MenuItem) => {
            item.setTitle('Open linked note');
            item.setIcon('lucide-external-link');
            item.onClick(() => {
              const linkPath = notePath.replace(/\.md$/, '');
              void app.workspace.openLinkText(linkPath, '', false);
            });
          });
        }

        menu.addItem((item: MenuItem) => {
          item.setTitle(region.linkedNote != null && region.linkedNote !== '' ? 'Change linked note' : 'Link note');
          item.setIcon('lucide-link');
          item.onClick(() => {
            openNativeNoteLinkModal(app, {
              onSave: (notePath: string | null) => {
                const updated = (mapData.regions ?? []).map((r: Region) =>
                  r.id === region.id ? { ...r, linkedNote: notePath ?? undefined } : r
                );
                handleRegionsChange(updated);
              },
              onClose: () => {},
              currentNotePath: region.linkedNote ?? null,
              objectType: null
            });
          });
        });

        addWeatherZoneMenuItems(menu, app, region, mapData.regions ?? [], handleRegionsChange);

        menu.addSeparator();

        menu.addItem((item: MenuItem) => {
          item.setTitle('Delete region');
          item.setIcon('lucide-trash-2');
          item.setWarning(true);
          item.onClick(() => {
            handleRegionsChange((mapData.regions ?? []).filter((r: Region) => r.id !== region.id));
          });
        });
      }

      menu.showAtPosition({ x: screenX, y: screenY });
    };

    doc.addEventListener('windrose:hex-context-menu', handleHexContextMenu);
    return () => doc.removeEventListener('windrose:hex-context-menu', handleHexContextMenu);
  }, [app, mapData, mapId, instanceId, subHexPath, enterSubHex, updateMapData, handleRegionsChange, containerRef]);
}

export { useHexContextMenu };
