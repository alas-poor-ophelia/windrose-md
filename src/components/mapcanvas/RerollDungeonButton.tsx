/**
 * RerollDungeonButton.jsx
 *
 * Button component for re-rolling generated dungeons.
 * Uses MapContext to access mapData and cell operations.
 * Only renders if the map has generationSettings.
 */









// Structural object types that should be preserved during objects-only reroll

import type { MapObject, Edge } from '#types/index';
import type { VNode } from 'preact';

import { useState } from 'preact/hooks';
import { useMapState, useMapOperations } from '../../context/MapContext';
import { generateDungeon } from '../../generation/dungeonGenerator';
import { resolveDungeonStyleColors } from '../../generation/dungeonStyleColors';
import type { RoomLike, CorridorResult } from '../../generation/objectPlacer';
import { stockDungeon } from '../../generation/objectPlacer';
import { ModalPortal } from '../modals/ModalPortal';
import { Icon } from '../shared/Icon';
import { tooltipRef } from '../shared/obsidianTooltip';
const STRUCTURAL_TYPES = new Set([
  'door-horizontal', 'door-vertical', 'secret-door',
  'stairs-up', 'stairs-down'
]);

const RerollDungeonButton = (): VNode | null => {
  const { mapData } = useMapState();
  const { onCellsChange, onObjectsChange, onEdgesChange } = useMapOperations();

  const [showConfirm, setShowConfirm] = useState(false);

  // Don't render if no generation settings
  if (mapData?.generationSettings?.preset == null || mapData.generationSettings.preset === '') {
    return null;
  }

  const settings = mapData.generationSettings;
  const hasStockingMetadata = Boolean(settings.stockingMetadata?.rooms);

  const handleClick = (): void => {
    setShowConfirm(true);
  };

  const handleRerollAll = (): void => {
    // Colors stored in the map's recipe win; style-resolved settings colors
    // fill the gap for maps generated before colors were recorded.
    const styleColors = resolveDungeonStyleColors(settings.configOverrides?.style);
    const overrides = {
      floorColor: styleColors.floor,
      wallColor: styleColors.wall,
      waterColor: styleColors.water,
      ...(settings.configOverrides ?? {})
    };
    const result = generateDungeon(settings.preset, undefined, overrides);
    const stockResult = stockDungeon(
      result.metadata.rooms,
      result.metadata.corridorResult,
      result.metadata.doorPositions,
      result.metadata.style ?? 'classic',
      {
        objectDensity: settings.configOverrides?.objectDensity ?? 1.0,
        monsterWeight: settings.configOverrides?.monsterWeight,
        emptyWeight: settings.configOverrides?.emptyWeight,
        featureWeight: settings.configOverrides?.featureWeight,
        trapWeight: settings.configOverrides?.trapWeight,
        useTemplates: settings.configOverrides?.useTemplates
      },
      {
        entryRoomId: result.metadata.entryRoomId,
        exitRoomId: result.metadata.exitRoomId,
        waterRoomIds: result.metadata.waterRoomIds
      }
    );
    const allObjects = [...result.objects, ...stockResult.objects];

    // One undo step: the cells and objects writes only pin their old values
    // (transient, as a live drag does) and the edges write commits all three.
    onCellsChange(result.cells, true);
    onObjectsChange(allObjects as MapObject[], true);
    onEdgesChange((result.edges ?? []) as Edge[], false);
    setShowConfirm(false);
  };

  const handleRerollObjectsOnly = (): void => {
    const meta = settings.stockingMetadata;
    if (!meta?.rooms) {
      setShowConfirm(false);
      return;
    }

    // Get current objects and filter to keep only structural ones
    const layer = mapData?.layers?.find(l => l.id === mapData.activeLayerId);
    const currentObjects = layer?.objects ?? [];
    const structuralObjects = currentObjects.filter(obj => STRUCTURAL_TYPES.has(obj.type));

    const stairPositions = structuralObjects
      .filter(obj => obj.type === 'stairs-up' || obj.type === 'stairs-down')
      .map(obj => ({ x: obj.position.x, y: obj.position.y }));

    const occupiedPositions = [...(meta.doorPositions ?? []), ...stairPositions];

    // Generate new stocking objects using saved metadata
    const stockResult = stockDungeon(
      meta.rooms as RoomLike[],
      meta.corridorResult as CorridorResult,
      occupiedPositions,
      meta.style ?? 'classic',
      {
        objectDensity: settings.configOverrides?.objectDensity ?? 1.0,
        monsterWeight: settings.configOverrides?.monsterWeight,
        emptyWeight: settings.configOverrides?.emptyWeight,
        featureWeight: settings.configOverrides?.featureWeight,
        trapWeight: settings.configOverrides?.trapWeight,
        useTemplates: settings.configOverrides?.useTemplates
      },
      {
        entryRoomId: meta.entryRoomId,
        exitRoomId: meta.exitRoomId,
        waterRoomIds: meta.waterRoomIds
      }
    );

    const allObjects = [...structuralObjects, ...stockResult.objects] as MapObject[];
    onObjectsChange(allObjects, false);
    setShowConfirm(false);
  };

  const handleCancel = (): void => {
    setShowConfirm(false);
  };

  const styleName = settings.configOverrides?.style ?? 'classic';

  return (
    <>
      <button
        className="windrose-tool-btn windrose-reroll-btn interactive-child"
        onClick={handleClick}
        ref={tooltipRef(`Re-roll dungeon (${styleName} ${settings.preset})`)}
      >
        <Icon icon="lucide-dices" />
      </button>

      {showConfirm && (
        <ModalPortal>
          <div className="windrose-reroll-confirm-overlay" onClick={handleCancel}>
            <div className="windrose-reroll-confirm-dialog" onClick={e => e.stopPropagation()}>
              <h3>Re-roll dungeon?</h3>
              {hasStockingMetadata ? (
                <>
                  <p>Choose what to regenerate:</p>
                  <p>You can undo this.</p>
                  <div className="windrose-reroll-confirm-buttons windrose-reroll-three-buttons">
                    <button className="windrose-btn windrose-btn-secondary" onClick={handleCancel}>
                      Cancel
                    </button>
                    <button className="windrose-btn windrose-btn-tertiary" onClick={handleRerollObjectsOnly} ref={tooltipRef('Keep the map layout, only regenerate monsters, features, and traps')}>
                      Objects only
                    </button>
                    <button className="windrose-btn windrose-btn-primary" onClick={handleRerollAll}>
                      Entire dungeon
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p>This will replace all cells and objects on the current layer with a new randomly generated dungeon.</p>
                  <p>You can undo this.</p>
                  <div className="windrose-reroll-confirm-buttons">
                    <button className="windrose-btn windrose-btn-secondary" onClick={handleCancel}>
                      Cancel
                    </button>
                    <button className="windrose-btn windrose-btn-primary" onClick={handleRerollAll}>
                      Re-roll
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </ModalPortal>
      )}
    </>
  );
};

export { RerollDungeonButton };