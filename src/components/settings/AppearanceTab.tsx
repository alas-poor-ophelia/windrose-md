/**
 * AppearanceTab.tsx
 *
 * Appearance settings tab for MapSettingsModal.
 * Handles color customization and grid line width.
 */

import type { HexColor } from '#types/core/common.types';
import type { PluginSettings } from '#types/settings/settings.types';
import type { VNode } from 'preact';

import { useState, useMemo } from 'preact/hooks';
import { ColorPicker } from '../shared/ColorPicker';
import { CollapsibleSection } from '../shared/CollapsibleSection';
import { useAppearance } from '../../context/MapSettingsContext';
import type { SettingsOverrides } from '../../context/MapSettingsContext';
import { resolveThemeColor } from '../../core/dmtConstants';
import { SettingItem } from './SettingItem';
import { ImageSearchField } from './ImageSearchField';
import { NativeToggle, NativeSlider } from './NativeControls';
import { Icon } from '../shared/Icon';
import { tooltipRef } from '../shared/obsidianTooltip';
import { fogPackImageFilename } from '../../content-packs/contentPackConstants';
import { resolveFrameWidth } from '../../core/settingsAccessor';
import type { InstalledPack } from '#types/content-packs/contentPack.types';

type ColorOverrideKey = keyof SettingsOverrides & keyof PluginSettings;

/** Props for ColorPickerItem */
interface ColorPickerItemProps {
  colorKey: ColorOverrideKey;
  label: string;
  defaultColor: HexColor;
  align?: 'left' | 'right';
}

/**
 * Individual color picker item for the 2x2 grid
 */
function ColorPickerItem({ colorKey, label, defaultColor, align = 'left' }: ColorPickerItemProps): VNode {
  const {
    useGlobalSettings,
    overrides,
    activeColorPicker,
    setActiveColorPicker,
    pendingCustomColorRef,
    handleColorChange,
    globalSettings
  } = useAppearance();

  const displayColor = resolveThemeColor(overrides[colorKey] as string);

  return (
    <div class="windrose-color-grid-item">
      <label class="windrose-form-label" style={{ marginBottom: '4px', fontSize: '12px' }}>{label}</label>
      <div style={{ display: 'flex', gap: '6px', alignItems: 'center', position: 'relative' }}>
        <button
          class="windrose-color-button"
          disabled={useGlobalSettings}
          onClick={() => !useGlobalSettings && setActiveColorPicker(colorKey)}
          style={{
            backgroundColor: displayColor,
            cursor: useGlobalSettings ? 'not-allowed' : 'pointer',
            minWidth: '80px'
          }}
        >
          <span class="windrose-color-button-label">{displayColor}</span>
        </button>

        <button
          class="windrose-color-reset-btn"
          disabled={useGlobalSettings}
          onClick={() => !useGlobalSettings && handleColorChange(colorKey, defaultColor)}
          ref={tooltipRef('Reset to default')}
          style={{ cursor: useGlobalSettings ? 'not-allowed' : 'pointer' }}
        >
          <Icon icon="lucide-rotate-ccw" />
        </button>

        <ColorPicker
          isOpen={activeColorPicker === colorKey && !useGlobalSettings}
          selectedColor={displayColor}
          onColorSelect={(color: HexColor) => handleColorChange(colorKey, color)}
          onClose={() => setActiveColorPicker(null)}
          onReset={() => handleColorChange(colorKey, globalSettings[colorKey])}
          customColors={[]}
          pendingCustomColorRef={pendingCustomColorRef}
          title={label}
          position="below"
          align={align}
        />
      </div>
    </div>
  );
}

/**
 * Fog of War appearance section
 */
function FogOfWarSection(): VNode {
  const {
    useGlobalSettings,
    overrides,
    activeColorPicker,
    setActiveColorPicker,
    pendingCustomColorRef,
    handleColorChange,
    globalSettings,
    fogImageDisplayName,
    fogImageSearchResults,
    setFogImageDisplayName,
    handleFogImageSearch,
    handleFogImageSelect,
    handleFogImageClear,
    THEME
  } = useAppearance();

  const [isOpen, setIsOpen] = useState(false);

  const handleToggle = (newIsOpen: boolean): void => {
    setIsOpen(newIsOpen);
  };

  const opacityPercent = Math.round((overrides.fogOfWarOpacity ?? 0.9) * 100);
  const subtitle = overrides.fogOfWarImage != null && overrides.fogOfWarImage !== ''
    ? `Texture, ${opacityPercent}% opacity`
    : `${overrides.fogOfWarColor ?? '#000000'}, ${opacityPercent}%`;

  return (
    <CollapsibleSection
      title="Fog of war"
      isOpen={isOpen}
      onToggle={handleToggle}
      subtitle={subtitle}
    >
      <div style={{ opacity: useGlobalSettings ? 0.5 : 1 }}>
        <SettingItem name="Fog color" description="Used when no fog texture is set, or when the texture cannot load.">
          <div style={{ display: 'flex', gap: '6px', alignItems: 'center', position: 'relative' }}>
            <button
              class="windrose-color-button"
              disabled={useGlobalSettings}
              onClick={() => !useGlobalSettings && setActiveColorPicker('fogOfWarColor')}
              style={{
                backgroundColor: overrides.fogOfWarColor ?? '#000000',
                cursor: useGlobalSettings ? 'not-allowed' : 'pointer',
                minWidth: '80px'
              }}
            >
              <span class="windrose-color-button-label">{overrides.fogOfWarColor ?? '#000000'}</span>
            </button>

            <button
              class="windrose-color-reset-btn"
              disabled={useGlobalSettings}
              onClick={() => !useGlobalSettings && handleColorChange('fogOfWarColor', THEME.fogOfWar.color)}
              ref={tooltipRef('Reset to default')}
              style={{ cursor: useGlobalSettings ? 'not-allowed' : 'pointer' }}
            >
              <Icon icon="lucide-rotate-ccw" />
            </button>

            <ColorPicker
              isOpen={activeColorPicker === 'fogOfWarColor' && !useGlobalSettings}
              selectedColor={overrides.fogOfWarColor ?? '#000000'}
              onColorSelect={(color: HexColor) => handleColorChange('fogOfWarColor', color)}
              onClose={() => setActiveColorPicker(null)}
              onReset={() => handleColorChange('fogOfWarColor', globalSettings.fogOfWarColor)}
              customColors={[]}
              pendingCustomColorRef={pendingCustomColorRef}
              title="Fog color"
              position="below"
              align="left"
            />
          </div>
        </SettingItem>

        <SettingItem
          name={`Fog opacity: ${Math.round((overrides.fogOfWarOpacity ?? 0.9) * 100)}%`}
          description="How much the fog hides what is under it, from 10% to 100%."
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <NativeSlider
              min={10}
              max={100}
              value={Math.round((overrides.fogOfWarOpacity ?? 0.9) * 100)}
              onChange={(val: number) => handleColorChange('fogOfWarOpacity', val / 100)}
              disabled={useGlobalSettings}
            />
            <button
              class="windrose-color-reset-btn"
              disabled={useGlobalSettings}
              onClick={() => !useGlobalSettings && handleColorChange('fogOfWarOpacity', 0.9)}
              ref={tooltipRef('Reset to default (90%)')}
              style={{ cursor: useGlobalSettings ? 'not-allowed' : 'pointer' }}
            >
              <Icon icon="lucide-rotate-ccw" />
            </button>
          </div>
        </SettingItem>

        <SettingItem
          name="Fog texture"
          description="An image from your vault, repeated across the fog in place of the solid color. Use one that repeats without visible seams."
          vertical
        >
          <ImageSearchField
            value={fogImageDisplayName}
            placeholder="Search images"
            disabled={useGlobalSettings}
            onSearch={(value: string) => {
              setFogImageDisplayName(value);
              void handleFogImageSearch(value);
            }}
            showClear={overrides.fogOfWarImage != null && overrides.fogOfWarImage !== ''}
            onClear={handleFogImageClear}
            results={fogImageSearchResults}
            onSelect={(image) => void handleFogImageSelect(image)}
          />
        </SettingItem>

        <InstalledFogPacks
          currentImage={overrides.fogOfWarImage}
          onSelect={(image) => void handleFogImageSelect(image)}
          disabled={useGlobalSettings}
        />

        <SettingItem
          name="Soft edges"
          description="Blurs the edge of the fog instead of drawing a hard line."
        >
          <NativeToggle
            value={overrides.fogOfWarBlurEnabled ?? false}
            onChange={() => handleColorChange('fogOfWarBlurEnabled', !(overrides.fogOfWarBlurEnabled ?? false))}
            disabled={useGlobalSettings}
          />
        </SettingItem>

        {(overrides.fogOfWarBlurEnabled ?? false) && (
          <SettingItem
            name={`Blur width: ${Math.round((overrides.fogOfWarBlurFactor ?? THEME.fogOfWar.blurFactor) * 100)}%`}
            description="Width of the blurred edge as a percentage of one cell or hex, from 5% to 100%."
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <NativeSlider
                min={5}
                max={100}
                value={Math.round((overrides.fogOfWarBlurFactor ?? THEME.fogOfWar.blurFactor) * 100)}
                onChange={(val: number) => handleColorChange('fogOfWarBlurFactor', val / 100)}
                disabled={useGlobalSettings}
              />
              <button
                class="windrose-color-reset-btn"
                disabled={useGlobalSettings}
                onClick={() => !useGlobalSettings && handleColorChange('fogOfWarBlurFactor', THEME.fogOfWar.blurFactor)}
                ref={tooltipRef('Reset to default (99%)')}
                style={{ cursor: useGlobalSettings ? 'not-allowed' : 'pointer' }}
              >
                <Icon icon="lucide-rotate-ccw" />
              </button>
            </div>
          </SettingItem>
        )}
      </div>
    </CollapsibleSection>
  );
}

/**
 * Appearance tab content
 */
function AppearanceTab(): VNode {
  const {
    useGlobalSettings,
    overrides,
    globalSettings,
    objectSetId,
    handleObjectSetChange,
    handleToggleUseGlobal,
    handleLineWidthChange,
    handleColorChange,
    THEME
  } = useAppearance();

  return (
    <div class="windrose-settings-tab-content">
      {globalSettings.objectSets && globalSettings.objectSets.length > 0 && (
        <SettingItem
          name="Object set"
          description="The object set this map uses in place of the one chosen in the plugin settings."
        >
          <select
            class="dropdown"
            value={objectSetId ?? ''}
            onChange={(e) => handleObjectSetChange(e.currentTarget.value || null)}
          >
            <option value="">Use plugin setting</option>
            {globalSettings.objectSets.map((set) => (
              <option key={set.id} value={set.id}>{set.name}</option>
            ))}
          </select>
        </SettingItem>
      )}

      <div class={`windrose-override-master${useGlobalSettings ? '' : ' windrose-override-master-active'}`}>
        <SettingItem
          name="Custom appearance settings"
          description="Use this map's own colors, grid line width, fog of war, map height, picture frame size, and coordinate text colors instead of the plugin settings."
        >
          <NativeToggle
            value={!useGlobalSettings}
            onChange={handleToggleUseGlobal}
          />
        </SettingItem>
      </div>

      <div style={{ opacity: useGlobalSettings ? 0.5 : 1 }}>
        <div
          class="windrose-color-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: '16px',
            padding: '12px 0'
          }}
        >
          <ColorPickerItem
            colorKey="gridLineColor"
            label="Grid line color"
            defaultColor={THEME.grid.lines}
          />
          <ColorPickerItem
            colorKey="backgroundColor"
            label="Background color"
            defaultColor={THEME.grid.background}
            align="right"
          />
          <ColorPickerItem
            colorKey="borderColor"
            label="Border color"
            defaultColor={THEME.cells.border}
          />
          <ColorPickerItem
            colorKey="coordinateKeyColor"
            label="Coordinate key color"
            defaultColor={THEME.coordinateKey.color}
            align="right"
          />
        </div>
      </div>

      <SettingItem
        name={`Grid line width: ${overrides.gridLineWidth ?? 1} px`}
        description="Thickness of grid lines and hex outlines, from 1 to 5 pixels."
      >
        <div className="windrose-slider-reset-row" style={{ display: 'flex', alignItems: 'center', gap: '8px', opacity: useGlobalSettings ? 0.5 : 1 }}>
          <NativeSlider
            min={1}
            max={5}
            value={overrides.gridLineWidth ?? 1}
            onChange={(val: number) => handleLineWidthChange(val)}
            disabled={useGlobalSettings}
          />
          <button
            class="windrose-color-reset-btn"
            disabled={useGlobalSettings}
            onClick={() => !useGlobalSettings && handleLineWidthChange(1)}
            ref={tooltipRef('Reset to default (1 px)')}
            style={{ cursor: useGlobalSettings ? 'not-allowed' : 'pointer' }}
          >
            <Icon icon="lucide-rotate-ccw" />
          </button>
        </div>
      </SettingItem>

      <FogOfWarSection />

      <SettingItem
        name="Map height"
        description="Height in pixels of this map when it is embedded in a note. Leave a field blank to use the plugin setting."
        vertical
      >
        <div style={{ display: 'flex', gap: '12px', width: '100%', opacity: useGlobalSettings ? 0.5 : 1 }}>
          <div style={{ flex: 1 }}>
            <label style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px', display: 'block' }}>Desktop</label>
            <input
              type="number"
              placeholder={String(globalSettings.canvasHeight ?? 600)}
              value={useGlobalSettings ? '' : (overrides.canvasHeight ?? '')}
              onChange={(e: Event) => !useGlobalSettings && handleColorChange('canvasHeight', (e.target as HTMLInputElement).value === '' ? undefined : parseInt((e.target as HTMLInputElement).value, 10))}
              disabled={useGlobalSettings}
              style={{
                width: '100%',
                padding: '6px 10px',
                borderRadius: '4px',
                border: '1px solid var(--background-modifier-border)',
                background: 'var(--background-primary)',
                color: 'var(--text-normal)',
                fontSize: '14px'
              }}
            />
          </div>
          <div style={{ flex: 1 }}>
            <label style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px', display: 'block' }}>Mobile</label>
            <input
              type="number"
              placeholder={String(globalSettings.canvasHeightMobile ?? 400)}
              value={useGlobalSettings ? '' : (overrides.canvasHeightMobile ?? '')}
              onChange={(e: Event) => !useGlobalSettings && handleColorChange('canvasHeightMobile', (e.target as HTMLInputElement).value === '' ? undefined : parseInt((e.target as HTMLInputElement).value, 10))}
              disabled={useGlobalSettings}
              style={{
                width: '100%',
                padding: '6px 10px',
                borderRadius: '4px',
                border: '1px solid var(--background-modifier-border)',
                background: 'var(--background-primary)',
                color: 'var(--text-normal)',
                fontSize: '14px'
              }}
            />
          </div>
        </div>
      </SettingItem>

      <SettingItem
        name="Picture frame size"
        description="Size in pixels of this map in picture frame mode (view-only display with every control hidden). Leave a field blank to use the plugin setting."
        vertical
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', width: '100%', opacity: useGlobalSettings ? 0.5 : 1 }}>
          <div style={{ display: 'flex', gap: '12px', width: '100%' }}>
            <FrameSizeInput
              label="Height (desktop)"
              placeholder={String(globalSettings.pictureFrameHeight ?? 400)}
              value={useGlobalSettings ? '' : (overrides.pictureFrameHeight ?? '')}
              disabled={useGlobalSettings}
              onCommit={(v) => handleColorChange('pictureFrameHeight', v)}
            />
            <FrameSizeInput
              label="Height (mobile)"
              placeholder={String(globalSettings.pictureFrameHeightMobile ?? 300)}
              value={useGlobalSettings ? '' : (overrides.pictureFrameHeightMobile ?? '')}
              disabled={useGlobalSettings}
              onCommit={(v) => handleColorChange('pictureFrameHeightMobile', v)}
            />
          </div>
          <div style={{ display: 'flex', gap: '12px', width: '100%' }}>
            <FrameSizeInput
              label="Width (desktop)"
              placeholder={String(resolveFrameWidth(globalSettings.pictureFrameWidth) ?? 'Full width')}
              value={useGlobalSettings ? '' : (overrides.pictureFrameWidth ?? '')}
              disabled={useGlobalSettings}
              onCommit={(v) => handleColorChange('pictureFrameWidth', v)}
            />
            <FrameSizeInput
              label="Width (mobile)"
              placeholder={String(resolveFrameWidth(globalSettings.pictureFrameWidthMobile) ?? 'Full width')}
              value={useGlobalSettings ? '' : (overrides.pictureFrameWidthMobile ?? '')}
              disabled={useGlobalSettings}
              onCommit={(v) => handleColorChange('pictureFrameWidthMobile', v)}
            />
          </div>
        </div>
      </SettingItem>
    </div>
  );
}

function FrameSizeInput({ label, placeholder, value, disabled, onCommit }: {
  label: string;
  placeholder: string;
  value: number | string;
  disabled: boolean;
  onCommit: (value: number | undefined) => void;
}): VNode {
  return (
    <div style={{ flex: 1 }}>
      <label style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px', display: 'block' }}>{label}</label>
      <input
        type="number"
        placeholder={placeholder}
        value={value}
        onChange={(e: Event) => !disabled && onCommit((e.target as HTMLInputElement).value === '' ? undefined : parseInt((e.target as HTMLInputElement).value, 10))}
        disabled={disabled}
        style={{
          width: '100%',
          padding: '6px 10px',
          borderRadius: '4px',
          border: '1px solid var(--background-modifier-border)',
          background: 'var(--background-primary)',
          color: 'var(--text-normal)',
          fontSize: '14px'
        }}
      />
    </div>
  );
}

function InstalledFogPacks({ currentImage, onSelect, disabled }: {
  currentImage: string | null | undefined;
  onSelect: (displayName: string) => void;
  disabled: boolean;
}): VNode | null {
  const { globalSettings } = useAppearance();

  const fogPacks = useMemo(
    (): InstalledPack[] => (globalSettings.installedContentPacks ?? []).filter((p: InstalledPack) => p.type === 'fog-pack'),
    [globalSettings.installedContentPacks]
  );

  if (fogPacks.length === 0) return null;

  return (
    <div style={{ marginBottom: '8px' }}>
      {fogPacks.map((pack: InstalledPack) => {
        const filename = fogPackImageFilename(pack);
        const isActive = currentImage != null && currentImage.endsWith(filename);
        return (
          <div
            key={pack.id}
            onClick={() => !disabled && onSelect(filename)}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '6px 10px',
              borderBottom: '1px solid var(--background-modifier-border)',
              cursor: disabled ? 'not-allowed' : 'pointer',
              opacity: disabled ? 0.5 : 1,
              background: isActive ? 'var(--background-modifier-hover)' : 'transparent'
            }}
          >
            <span style={{ fontSize: '13px', color: 'var(--text-normal)' }}>{pack.name}</span>
            {isActive && (
              <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>In use</span>
            )}
          </div>
        );
      })}
    </div>
  );
}

export { AppearanceTab, ColorPickerItem };