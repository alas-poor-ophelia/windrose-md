/**
 * CoordinateDisplaySection.tsx
 *
 * Coordinate display configuration for hex maps.
 * Handles display mode (rectangular vs radial) and text colors.
 */

import type { VNode } from 'preact';

import { useHexGrid, useAppearance } from '../../../context/MapSettingsContext';
import { CollapsibleSection } from '../../shared/CollapsibleSection';
import { ColorPickerItem } from '../AppearanceTab';
import { SettingItem } from '../SettingItem';









/** Coordinate display mode type */

/** Theme constants for coordinates */

/** Map settings context for coordinate mode */

/** Map settings context for coordinate colors */

/**
 * Coordinate display mode selector
 */
function CoordinateModeContent(): VNode {
  const {
    coordinateDisplayMode,
    setCoordinateDisplayMode
  } = useHexGrid();

  return (
    <SettingItem name="Display mode" description="How hexes are labeled when you show coordinates (C by default)" vertical>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', cursor: 'pointer' }}>
          <input
            type="radio"
            name="coordMode"
            value="rectangular"
            checked={coordinateDisplayMode === 'rectangular'}
            onChange={() => setCoordinateDisplayMode('rectangular')}
            style={{ marginTop: '2px' }}
          />
          <div>
            <span style={{ fontWeight: 500 }}>Rectangular (A1, B2, C3)</span>
            <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '2px' }}>
              Column letter and row number
            </p>
          </div>
        </label>

        <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', cursor: 'pointer' }}>
          <input
            type="radio"
            name="coordMode"
            value="radial"
            checked={coordinateDisplayMode === 'radial'}
            onChange={() => setCoordinateDisplayMode('radial')}
            style={{ marginTop: '2px' }}
          />
          <div>
            <span style={{ fontWeight: 500 }}>Radial (⬡, 1-1, 2-5)</span>
            <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '2px' }}>
              Ring number and position in the ring, counted from the center hex
            </p>
          </div>
        </label>
      </div>
    </SettingItem>
  );
}

/**
 * Coordinate text color pickers
 */
function CoordinateColorsContent(): VNode {
  const {
    useGlobalSettings,
    THEME
  } = useAppearance();

  return (
    <SettingItem
      name="Text colors"
      description={useGlobalSettings
        ? 'These follow the plugin settings. To change them for this map, turn on "Custom appearance settings" in the Appearance tab.'
        : 'Colors of the coordinate labels on this map.'}
      vertical
    >
      <div
        style={{
          opacity: useGlobalSettings ? 0.5 : 1,
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: '16px'
        }}
      >
        <ColorPickerItem
          colorKey="coordinateTextColor"
          label="Coordinate text color"
          defaultColor={THEME.coordinateText.color}
        />
        <ColorPickerItem
          colorKey="coordinateTextShadow"
          label="Coordinate text shadow"
          defaultColor={THEME.coordinateText.shadow}
          align="right"
        />
      </div>
    </SettingItem>
  );
}

/**
 * Combined coordinate display section - collapsible, starts collapsed
 */
function CoordinateDisplaySection(): VNode {
  const { coordinateDisplayMode } = useHexGrid();

  const subtitle = coordinateDisplayMode === 'rectangular' ? 'A1, B2, C3' : 'Ring and position';

  return (
    <CollapsibleSection
      title="Coordinate display"
      defaultOpen={false}
      subtitle={subtitle}
    >
      <CoordinateModeContent />
      <CoordinateColorsContent />
    </CollapsibleSection>
  );
}

export { CoordinateDisplaySection };