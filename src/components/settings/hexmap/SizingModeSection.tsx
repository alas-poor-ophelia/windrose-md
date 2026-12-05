/**
 * SizingModeSection.tsx
 *
 * Grid sizing configuration for hex maps with background images.
 * Provides Quick Setup (density presets) and Advanced (measurement) modes.
 */

import type { VNode } from 'preact';

import { useBackgroundImage, useHexGrid } from '../../../context/MapSettingsContext';
import { GRID_DENSITY_PRESETS, columnsForDensity } from '../settingsReducer';
import { calculateGridFromColumns, hexSizeToMeasurement, measurementToHexSize, getFineTuneRange, MEASUREMENT_EDGE, MEASUREMENT_CORNER } from '../../../geometry/core/hexMeasurements';
import { CollapsibleSection } from '../../shared/CollapsibleSection';
import { SettingItem } from '../SettingItem';
import { NativeSlider } from '../NativeControls';

/**
 * Quick Setup tab content - density presets
 */
function DensityModeContent(): VNode {
  const {
    gridDensity,
    customColumns,
    imageDimensions,
    orientation,
    handleDensityChange,
    handleCustomColumnsChange
  } = useBackgroundImage();
  const { hexBounds } = useHexGrid();

  return (
    <div>
      <SettingItem name="Grid density" vertical>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          {(['sparse', 'medium', 'dense'] as const).map((presetKey) => (
            <label key={presetKey} style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', cursor: 'pointer' }}>
              <input
                type="radio"
                name="gridDensity"
                value={presetKey}
                checked={gridDensity === presetKey}
                onChange={() => handleDensityChange(presetKey)}
                style={{ marginTop: '2px' }}
              />
              <div>
                <span style={{ fontWeight: 500 }}>{GRID_DENSITY_PRESETS[presetKey].label}</span>
                <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '2px' }}>
                  {GRID_DENSITY_PRESETS[presetKey].description}
                </p>
              </div>
            </label>
          ))}

          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
            <input
              type="radio"
              name="gridDensity"
              value="custom"
              checked={gridDensity === 'custom'}
              onChange={() => handleDensityChange('custom')}
            />
            <span style={{ fontWeight: 500 }}>Custom</span>
            <input
              type="number"
              min="1"
              max="200"
              value={customColumns}
              onChange={(e: Event) => handleCustomColumnsChange(Number((e.target as HTMLInputElement).value))}
              disabled={gridDensity !== 'custom'}
              style={{
                width: '60px',
                padding: '4px 8px',
                borderRadius: '4px',
                border: '1px solid var(--background-modifier-border)',
                background: 'var(--background-primary)',
                color: 'var(--text-normal)',
                fontSize: '13px',
                opacity: gridDensity !== 'custom' ? 0.5 : 1
              }}
            />
            <span style={{ fontSize: '13px', color: 'var(--text-muted)' }}>columns</span>
          </label>
        </div>
      </SettingItem>

      {/* Show calculated result */}
      {imageDimensions && (
        <div style={{ marginTop: '12px', padding: '8px', background: 'var(--background-secondary)', borderRadius: '4px' }}>
          <p style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
            Result: {hexBounds.maxCol} columns × {hexBounds.maxRow} rows
            {(() => {
              const columns = columnsForDensity(gridDensity, customColumns);
              const calc = calculateGridFromColumns(imageDimensions.width, imageDimensions.height, columns, orientation);
              return ` (hexes about ${Math.round(hexSizeToMeasurement(calc.hexSize, MEASUREMENT_EDGE, orientation))} px edge to edge)`;
            })()}
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * Advanced tab content - measurement mode
 */
function MeasurementModeContent(): VNode {
  const {
    measurementMethod,
    measurementSize,
    fineTuneOffset,
    handleMeasurementMethodChange,
    handleMeasurementSizeChange,
    handleFineTuneChange,
    handleFineTuneReset,
    orientation
  } = useBackgroundImage();
  const { hexBounds } = useHexGrid();

  const baseHexSize = measurementToHexSize(measurementSize, measurementMethod, orientation);
  const fineTuneEnabled = fineTuneOffset !== 0;
  const effectiveHexSize = fineTuneEnabled ? baseHexSize + fineTuneOffset : baseHexSize;
  const fineTuneRange = getFineTuneRange(baseHexSize);

  return (
    <div>
      <SettingItem name="Measurement method">
        <div style={{ display: 'flex', gap: '12px' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
            <input
              type="radio"
              name="measurementMethod"
              value={MEASUREMENT_EDGE}
              checked={measurementMethod === MEASUREMENT_EDGE}
              onChange={() => handleMeasurementMethodChange(MEASUREMENT_EDGE)}
            />
            <span style={{ fontSize: '13px' }}>Edge to edge</span>
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
            <input
              type="radio"
              name="measurementMethod"
              value={MEASUREMENT_CORNER}
              checked={measurementMethod === MEASUREMENT_CORNER}
              onChange={() => handleMeasurementMethodChange(MEASUREMENT_CORNER)}
            />
            <span style={{ fontSize: '13px' }}>Corner to corner</span>
          </label>
        </div>
      </SettingItem>

      <SettingItem name="Hex size in the image">
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <input
            type="number"
            min="10"
            max="500"
            step="1"
            value={measurementSize}
            onChange={(e: Event) => handleMeasurementSizeChange(Number((e.target as HTMLInputElement).value))}
            style={{
              width: '80px',
              padding: '4px 8px',
              borderRadius: '4px',
              border: '1px solid var(--background-modifier-border)',
              background: 'var(--background-primary)',
              color: 'var(--text-normal)',
              fontSize: '13px'
            }}
          />
          <span style={{ fontSize: '13px', color: 'var(--text-muted)' }}>pixels</span>
        </div>
      </SettingItem>

      {/* Calculated result */}
      <div style={{ padding: '8px', background: 'var(--background-secondary)', borderRadius: '4px', marginBottom: '12px' }}>
        <p style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
          Result: {hexBounds.maxCol} columns × {hexBounds.maxRow} rows
          {` (hex size ${effectiveHexSize.toFixed(1)} px, center to corner)`}
        </p>
      </div>

      {/* Fine-tune section */}
      <details style={{ marginTop: '12px' }}>
        <summary style={{
          cursor: 'pointer',
          fontWeight: '500',
          fontSize: '13px',
          color: 'var(--text-normal)',
          padding: '4px 0',
          userSelect: 'none'
        }}>
          Fine-tune alignment
        </summary>

        <div style={{ marginTop: '8px', padding: '12px', background: 'var(--background-secondary)', borderRadius: '4px' }}>
          <SettingItem
            name="Hex size"
            description="Distance from a hex's center to a corner, in pixels. Adjust it if the hexes drift out of line with the grid in your image."
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <input
                type="number"
                min={fineTuneRange.min}
                max={fineTuneRange.max}
                step="0.5"
                value={effectiveHexSize.toFixed(1)}
                onChange={(e: Event) => handleFineTuneChange(parseFloat((e.target as HTMLInputElement).value))}
                style={{
                  width: '80px',
                  padding: '4px 8px',
                  borderRadius: '4px',
                  border: '1px solid var(--background-modifier-border)',
                  background: 'var(--background-primary)',
                  color: 'var(--text-normal)',
                  fontSize: '13px'
                }}
              />
              <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>px</span>

              {fineTuneOffset !== 0 && (
                <>
                  <span style={{ fontSize: '12px', color: 'var(--text-accent)' }}>
                    ({fineTuneOffset > 0 ? '+' : ''}{fineTuneOffset.toFixed(1)})
                  </span>
                  <button
                    onClick={handleFineTuneReset}
                    style={{
                      padding: '4px 8px',
                      fontSize: '11px',
                      background: 'var(--interactive-normal)',
                      border: 'none',
                      borderRadius: '3px',
                      cursor: 'pointer',
                      color: 'var(--text-normal)'
                    }}
                  >
                    Reset
                  </button>
                </>
              )}
            </div>
          </SettingItem>
        </div>
      </details>
    </div>
  );
}

/**
 * Sizing mode section with tabbed interface
 */
function SizingModeSection(): VNode | null {
  const {
    backgroundImagePath,
    imageDimensions,
    sizingMode,
    imageOpacity,
    setImageOpacity,
    imageOffsetX,
    setImageOffsetX,
    imageOffsetY,
    setImageOffsetY,
    handleSizingModeChange,
    onOpenAlignmentMode
  } = useBackgroundImage();

  // Only show when image is selected and dimensions are loaded
  if (backgroundImagePath == null || backgroundImagePath === '' || !imageDimensions) {
    return null;
  }

  return (
    <div style={{ marginTop: '20px' }}>
      {/* Tab buttons */}
      <div style={{
        display: 'flex',
        gap: '4px',
        borderBottom: '1px solid var(--background-modifier-border)',
        marginBottom: '16px'
      }}>
        <button
          onClick={() => handleSizingModeChange('density')}
          style={{
            flex: 1,
            padding: '8px 16px',
            background: sizingMode === 'density' ? 'var(--background-modifier-hover)' : 'transparent',
            border: 'none',
            borderBottom: sizingMode === 'density' ? '2px solid var(--interactive-accent)' : '2px solid transparent',
            color: sizingMode === 'density' ? 'var(--text-normal)' : 'var(--text-muted)',
            cursor: 'pointer',
            fontSize: '13px',
            fontWeight: sizingMode === 'density' ? '600' : '400',
            transition: 'all 0.2s'
          }}
        >
          By column count
        </button>
        <button
          onClick={() => handleSizingModeChange('measurement')}
          style={{
            flex: 1,
            padding: '8px 16px',
            background: sizingMode === 'measurement' ? 'var(--background-modifier-hover)' : 'transparent',
            border: 'none',
            borderBottom: sizingMode === 'measurement' ? '2px solid var(--interactive-accent)' : '2px solid transparent',
            color: sizingMode === 'measurement' ? 'var(--text-normal)' : 'var(--text-muted)',
            cursor: 'pointer',
            fontSize: '13px',
            fontWeight: sizingMode === 'measurement' ? '600' : '400',
            transition: 'all 0.2s'
          }}
        >
          By hex size
        </button>
      </div>

      {/* Tab content */}
      {sizingMode === 'density' && <DensityModeContent />}
      {sizingMode === 'measurement' && <MeasurementModeContent />}

      {/* Opacity slider */}
      <SettingItem
        name={`Image opacity: ${Math.round(imageOpacity * 100)}%`}
        description="Lower opacity makes the grid more visible over the image."
      >
        <NativeSlider
          min={0}
          max={100}
          value={Math.round(imageOpacity * 100)}
          onChange={(val: number) => setImageOpacity(val / 100)}
        />
      </SettingItem>

      {/* Image offset controls */}
      <CollapsibleSection
        title="Image offset"
        defaultOpen={false}
        subtitle={`X: ${imageOffsetX}, Y: ${imageOffsetY}`}
      >
        <SettingItem name="Offset" description="How far the image is moved from the center of the grid, in pixels.">
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <span style={{ color: 'var(--text-muted)', fontSize: '13px' }}>X:</span>
            <input
              type="number"
              value={imageOffsetX}
              onChange={(e: Event) => setImageOffsetX(parseInt((e.target as HTMLInputElement).value, 10) || 0)}
              style={{
                width: '70px',
                padding: '4px 8px',
                borderRadius: '4px',
                border: '1px solid var(--background-modifier-border)',
                background: 'var(--background-primary)',
                color: 'var(--text-normal)',
                fontSize: '13px'
              }}
            />
            <span style={{ color: 'var(--text-muted)', fontSize: '13px' }}>Y:</span>
            <input
              type="number"
              value={imageOffsetY}
              onChange={(e: Event) => setImageOffsetY(parseInt((e.target as HTMLInputElement).value, 10) || 0)}
              style={{
                width: '70px',
                padding: '4px 8px',
                borderRadius: '4px',
                border: '1px solid var(--background-modifier-border)',
                background: 'var(--background-primary)',
                color: 'var(--text-normal)',
                fontSize: '13px'
              }}
            />
          </div>
        </SettingItem>

        <SettingItem name="Interactive alignment" description="Drag the image on the map until it lines up with the grid. This dialog closes without saving, so save other changes first.">
          <button
            onClick={() => onOpenAlignmentMode?.(imageOffsetX, imageOffsetY)}
            class="mod-cta"
            style={{ padding: '6px 12px', fontSize: '12px' }}
          >
            Align image…
          </button>
        </SettingItem>
      </CollapsibleSection>
    </div>
  );
}

export { SizingModeSection };