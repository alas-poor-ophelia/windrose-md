/**
 * VisibilityToolbar.tsx
 *
 * Compact horizontal toolbar for toggling layer visibility.
 * Overlays below the ToolPalette when eye button is clicked.
 * Extended with Fog of War tools panel.
 */

import type { MapType } from '#types/core/map.types';
import type { LayerVisibility } from '#types/contexts/context.types';
import type { VNode } from 'preact';
import { Icon } from '../shared/Icon';
import { useFeatureFlags } from '../../hooks/state/useFeatureFlags';
import { useWeatherStore } from '../../context/WeatherContext';
import { tooltipRef } from '../shared/obsidianTooltip';

/** Fog of War tool identifiers */
export type FogTool = 'paint' | 'erase' | 'rectangle' | null;

/** Fog of War state from active layer */
export interface FogOfWarState {
  initialized: boolean;
  enabled: boolean;
  activeTool: FogTool;
}

/** Layer definition for visibility toggles */
interface LayerDef extends LayerOffer {
  id: keyof LayerVisibility;
  icon: string;
  tooltip: string;
}

/** What a layer toggle needs to say about where it applies */
interface LayerOffer {
  hexOnly?: boolean;
  /** Offered only while the map has weather (store.hasWeather) */
  requiresWeather?: boolean;
}

/**
 * The layer toggles that apply: hex-only toggles on hex maps, the weather
 * toggle while the map has weather. Shared by this toolbar and the dock's
 * View panel.
 */
function offeredLayers<T extends LayerOffer>(layers: readonly T[], mapType: MapType, hasWeather: boolean): T[] {
  return layers.filter(layer =>
    (layer.hexOnly !== true || mapType === 'hex') &&
    (layer.requiresWeather !== true || hasWeather)
  );
}

/** Props for VisibilityToolbar component */
interface VisibilityToolbarProps {
  isOpen: boolean;
  layerVisibility: LayerVisibility;
  onToggleLayer: (layerId: keyof LayerVisibility) => void;
  mapType: MapType;
  showFogTools?: boolean;
  onFogToolsToggle?: () => void;
  /** Enter picture frame mode (locked embed view). Block mode only. */
  onTogglePictureFrame?: () => void;
  /** True when a locked default viewport is set for picture frame mode. */
  viewLocked?: boolean;
  /** Lock/unlock the current viewport as the picture-frame default view. */
  onToggleViewLock?: () => void;
}

const VisibilityToolbar = ({
  isOpen,
  layerVisibility,
  onToggleLayer,
  mapType,
  showFogTools = false,
  onFogToolsToggle,
  onTogglePictureFrame,
  viewLocked = false,
  onToggleViewLock
}: VisibilityToolbarProps): VNode => {
  const featureFlags = useFeatureFlags();
  const { hasWeather } = useWeatherStore();
  const layers: LayerDef[] = [
    {
      id: 'grid',
      icon: 'lucide-grid-2x-2x',
      tooltip: 'grid'
    },
    {
      id: 'objects',
      icon: 'lucide-boxes',
      tooltip: 'objects'
    },
    {
      id: 'textLabels',
      icon: 'lucide-type',
      tooltip: 'text labels'
    },
    {
      id: 'savedRoutes',
      icon: 'lucide-route',
      tooltip: 'saved routes'
    },
    {
      id: 'hexCoordinates',
      icon: 'lucide-key-round',
      tooltip: 'hex coordinates. The C key also shows them.',
      hexOnly: true
    },
    {
      id: 'regions',
      icon: 'lucide-hexagon',
      tooltip: 'regions',
      hexOnly: true
    },
    {
      id: 'outlines',
      icon: 'lucide-spline',
      tooltip: 'outlines',
      hexOnly: true
    },
    {
      id: 'weather',
      icon: 'lucide-cloud-sun',
      tooltip: 'weather',
      requiresWeather: true
    }
  ];

  const visibleLayers = offeredLayers(layers, mapType, hasWeather);

  return (
    <div className={`windrose-visibility-toolbar ${isOpen ? 'windrose-visibility-toolbar-open' : ''}`}>
      {visibleLayers.map(layer => {
        const isVisible = layerVisibility[layer.id];

        return (
          <button
            key={layer.id}
            className={`windrose-visibility-btn ${isVisible !== true ? 'windrose-visibility-btn-hidden' : ''}`}
            onClick={() => onToggleLayer(layer.id)}
            ref={tooltipRef(`${isVisible === true ? 'Hide' : 'Show'} ${layer.tooltip}`)}
          >
            <Icon icon={layer.icon} />
            {isVisible !== true && (
              <svg
                className="windrose-visibility-strikethrough"
                viewBox="0 0 24 24"
                xmlns="http://www.w3.org/2000/svg"
              >
                <line
                  x1="4" y1="4"
                  x2="20" y2="20"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              </svg>
            )}
          </button>
        );
      })}

      {featureFlags.fogOfWar && (
        <>
          <div className="windrose-visibility-separator" />

          <div className="windrose-fow-section">
            <button
              className={`windrose-fow-toggle-btn ${showFogTools ? 'expanded' : ''}`}
              onClick={onFogToolsToggle}
              ref={tooltipRef('Fog of war tools')}
            >
              <Icon icon="lucide-cloud-fog" />
              <span className="windrose-fow-label">Fog</span>
            </button>
          </div>
        </>
      )}

      {onTogglePictureFrame && (
        <>
          <div className="windrose-visibility-separator" />

          <button
            className="windrose-visibility-btn"
            onClick={onTogglePictureFrame}
            ref={tooltipRef('Picture frame mode (hide all controls, view only)')}
          >
            <Icon icon="lucide-frame" />
          </button>

          {onToggleViewLock && (
            <button
              className={`windrose-visibility-btn${viewLocked ? ' windrose-visibility-btn-active' : ''}`}
              onClick={onToggleViewLock}
              ref={tooltipRef(viewLocked
                ? 'Unlock the view that picture frame mode opens at'
                : 'Lock the current view as the one picture frame mode opens at')}
            >
              <Icon icon={viewLocked ? 'lucide-lock' : 'lucide-lock-open'} />
            </button>
          )}
        </>
      )}
    </div>
  );
};

export { VisibilityToolbar, offeredLayers };