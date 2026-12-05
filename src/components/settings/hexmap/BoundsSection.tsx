/**
 * BoundsSection.tsx
 *
 * Map bounds configuration section for hex maps.
 * Handles column/row limits for rectangular or radius for radial bounds.
 */








/** Hex bounds configuration */

import { useHexGrid, useBackgroundImage } from '../../../context/MapSettingsContext';
import type { VNode } from 'preact';
import { SettingItem } from '../SettingItem';
import { NativeToggle } from '../NativeControls';
import { tooltipRef } from '../../shared/obsidianTooltip';

type BoundsShape = 'rectangular' | 'radial';

/** Map settings context shape for this component */

/**
 * Map bounds configuration section
 */
function BoundsSection(): VNode {
  const {
    hexBounds,
    boundsShape,
    boundsLocked,
    handleHexBoundsChange,
    handleBoundsShapeChange,
    handleRadiusChange,
    handleBoundsLockToggle
  } = useHexGrid();
  const { backgroundImagePath } = useBackgroundImage();

  const getPlayableAreaLabel = (): string => {
    if (boundsShape === 'radial') {
      const maxRing = hexBounds.maxRing ?? 5;
      const totalHexes = 1 + 3 * maxRing * (maxRing + 1);
      return `Radius ${maxRing} (${totalHexes} hexes)`;
    }
    const maxColLetter = String.fromCharCode(65 + Math.min(hexBounds.maxCol - 1, 25));
    const overflow = hexBounds.maxCol > 26 ? '+' : '';
    return `A1 to ${maxColLetter}${overflow}${hexBounds.maxRow}`;
  };

  const isDisabled = boundsLocked && backgroundImagePath != null && backgroundImagePath !== '';

  const inputStyle = {
    width: '60px',
    padding: '4px 8px',
    borderRadius: '4px',
    border: '1px solid var(--background-modifier-border)',
    background: isDisabled ? 'var(--background-secondary)' : 'var(--background-primary)',
    color: isDisabled ? 'var(--text-muted)' : 'var(--text-normal)',
    fontSize: '13px'
  };

  return (
    <div>
      <SettingItem
        name="Bounds shape"
        description="Rectangular lays hexes out in columns and rows. Radial builds rings of hexes around a center hex."
      >
        <select
          value={boundsShape}
          onChange={(e: Event) => handleBoundsShapeChange((e.target as HTMLSelectElement).value as BoundsShape)}
          disabled={isDisabled}
          style={{
            padding: '4px 8px',
            borderRadius: '4px',
            border: '1px solid var(--background-modifier-border)',
            background: isDisabled ? 'var(--background-secondary)' : 'var(--background-primary)',
            color: isDisabled ? 'var(--text-muted)' : 'var(--text-normal)',
            fontSize: '13px'
          }}
        >
          <option value="rectangular">Rectangular</option>
          <option value="radial">Radial</option>
        </select>
      </SettingItem>

      <SettingItem
        name={boundsShape === 'radial' ? 'Radius' : 'Map bounds'}
        description={`Playable area: ${getPlayableAreaLabel()}${isDisabled ? ' (set by the background image while "Lock bounds to image" is on)' : ''}`}
      >
        {boundsShape === 'radial' ? (
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', opacity: isDisabled ? 0.6 : 1 }}>
            <input
              type="number"
              min="1"
              max="100"
              value={hexBounds.maxRing ?? 5}
              onChange={(e: Event) => handleRadiusChange((e.target as HTMLInputElement).value)}
              disabled={isDisabled}
              ref={tooltipRef('Rings of hexes around the center hex')}
              style={inputStyle}
            />
            <span style={{ color: 'var(--text-muted)', fontSize: '12px' }}>rings</span>
          </div>
        ) : (
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', opacity: isDisabled ? 0.6 : 1 }}>
            <input
              type="number"
              min="1"
              max="1000"
              value={hexBounds.maxCol}
              onChange={(e: Event) => handleHexBoundsChange('maxCol', (e.target as HTMLInputElement).value)}
              disabled={isDisabled}
              style={inputStyle}
            />
            <span style={{ color: 'var(--text-muted)' }}>&times;</span>
            <input
              type="number"
              min="1"
              max="1000"
              value={hexBounds.maxRow}
              onChange={(e: Event) => handleHexBoundsChange('maxRow', (e.target as HTMLInputElement).value)}
              disabled={isDisabled}
              style={inputStyle}
            />
          </div>
        )}
      </SettingItem>

      {backgroundImagePath != null && backgroundImagePath !== '' && (
        <SettingItem
          name="Lock bounds to image"
          description="Windrose works out the bounds from the image size. Turn off to set the bounds yourself."
        >
          <NativeToggle
            value={boundsLocked}
            onChange={handleBoundsLockToggle}
          />
        </SettingItem>
      )}
    </div>
  );
}

export { BoundsSection };