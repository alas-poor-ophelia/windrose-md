/**
 * RegionPanel.tsx
 *
 * Floating panel for hex map region management.
 * Lists all regions with visibility toggles and color indicators.
 * Clicking a region centers the map on it.
 */

import type { Region } from '#types/core/map.types';
import type { VNode } from 'preact';

import { useMemo } from 'preact/hooks';
import { Menu } from 'obsidian';
import { Icon } from '../shared/Icon';
import { tooltipRef } from '../shared/obsidianTooltip';
import { useWeatherStore } from '../../context/WeatherContext';
import { useWeatherFog } from '../../weather/weatherFog';

const REGION_NAME_MAX_LENGTH = 20;
const REGION_NAME_TRUNCATE_AT = 17;

interface RegionPanelProps {
  regions: Region[];
  onRegionsChange: (regions: Region[]) => void;
  isOpen?: boolean;
  /** Per-mount instance id — stamped into center-on-region events. */
  instanceId?: string;
  /** Present while the Almanac is offered: opens it on a weather-bound region */
  onOpenInAlmanac?: (regionId: string) => void;
}

const RegionPanel = ({
  regions,
  onRegionsChange,
  isOpen = false,
  instanceId,
  onOpenInAlmanac
}: RegionPanelProps): VNode | null => {

  const getDisplayName = (name: string): string => {
    return name.length > REGION_NAME_MAX_LENGTH
      ? name.slice(0, REGION_NAME_TRUNCATE_AT) + '…'
      : name;
  };

  const handleToggleVisibility = (regionId: string, e: Event): void => {
    e.stopPropagation();
    const updated = regions.map(r =>
      r.id === regionId ? { ...r, visible: !r.visible } : r
    );
    onRegionsChange(updated);
  };

  const handleRegionClick = (regionId: string, e: MouseEvent): void => {
    // Dispatch on the document that owns this panel (popout-safe).
    const doc = e.currentTarget instanceof Node ? (e.currentTarget.ownerDocument ?? activeDocument) : activeDocument;
    doc.dispatchEvent(new CustomEvent('windrose:center-on-region', {
      detail: { regionId, instanceId }
    }));
  };

  // The row's own menu; without it the right-click reaches the note editor's.
  const handleRegionContextMenu = (region: Region, e: MouseEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    const doc = e.currentTarget instanceof Node ? (e.currentTarget.ownerDocument ?? activeDocument) : activeDocument;
    const menu = new Menu();
    menu.addItem(item => item
      .setTitle(`Edit region: ${region.name}`)
      .setIcon('lucide-pencil')
      .onClick(() => {
        doc.dispatchEvent(new CustomEvent('windrose:edit-region', { detail: { regionId: region.id, instanceId } }));
      }));
    menu.addItem(item => item
      .setTitle(region.visible ? 'Hide region' : 'Show region')
      .setIcon(region.visible ? 'lucide-eye-off' : 'lucide-eye')
      .onClick(() => handleToggleVisibility(region.id, e)));
    menu.showAtMouseEvent(e);
  };

  const sortedRegions = useMemo(() => {
    return [...regions].sort((a, b) => a.order - b.order);
  }, [regions]);

  // The view day's weather per weather-bound region the players can see,
  // in the weather plugin's own wording; no entry when unbound, mostly
  // under fog, or the plugin is unavailable
  const weather = useWeatherStore();
  const { revealedAreas } = useWeatherFog();
  const weatherLines = useMemo(() => {
    const lines = new Map<string, string>();
    const day = weather.viewDay;
    if (!weather.hasWeather || day == null) return lines;
    for (const area of revealedAreas) {
      if (area.regionId == null) continue;
      const report = weather.report(area.zoneId, day);
      lines.set(area.regionId, report != null ? weather.describe(report) : 'Weather zone not found');
    }
    return lines;
  }, [weather, revealedAreas]);

  return (
    <div
      className={`windrose-region-panel ${isOpen ? 'windrose-region-panel-open' : ''}`}
    >
      <div className="windrose-region-panel-header">
        <Icon icon="lucide-map" size={12} />
        <span>Regions</span>
      </div>

      {sortedRegions.length === 0 && (
        <div className="windrose-region-panel-empty">
          No regions yet. Choose the region tool and click or drag across hexes to make one.
        </div>
      )}

      {sortedRegions.map(region => (
        <button
          key={region.id}
          className={`windrose-region-item ${!region.visible ? 'windrose-region-item-hidden' : ''}`}
          onClick={(e) => handleRegionClick(region.id, e)}
          onContextMenu={(e) => handleRegionContextMenu(region, e)}
          ref={tooltipRef(weatherLines.has(region.id)
            ? `${region.name} (${region.hexes.length} ${region.hexes.length === 1 ? 'hex' : 'hexes'})\n${weatherLines.get(region.id) ?? ''}`
            : `${region.name} (${region.hexes.length} ${region.hexes.length === 1 ? 'hex' : 'hexes'})`)}
        >
          <span
            className="windrose-region-color-dot"
            style={{
              backgroundColor: region.color,
              opacity: region.visible ? 1 : 0.4
            }}
          />
          <span className="windrose-region-name">
            {getDisplayName(region.name)}
          </span>
          {weatherLines.has(region.id) && (onOpenInAlmanac != null ? (
            <button
              className="windrose-region-visibility-btn windrose-region-almanac-btn"
              onClick={(e: Event) => { e.stopPropagation(); onOpenInAlmanac(region.id); }}
              ref={tooltipRef('Open in almanac')}
              aria-label="Open in almanac"
            >
              <Icon icon="lucide-cloud-sun" size={12} />
            </button>
          ) : (
            <span className="windrose-region-weather-icon">
              <Icon icon="lucide-cloud-sun" size={12} />
            </span>
          ))}
          <button
            className="windrose-region-visibility-btn"
            onClick={(e: Event) => handleToggleVisibility(region.id, e)}
            ref={tooltipRef(region.visible ? 'Hide region' : 'Show region')}
          >
            <Icon icon={region.visible ? 'lucide-eye' : 'lucide-eye-off'} size={12} />
          </button>
        </button>
      ))}
    </div>
  );
};

export { RegionPanel };