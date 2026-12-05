/**
 * MoodPanel.tsx
 *
 * The Mood panel: header (label, on/off switch, reset), preset chips with
 * map thumbnails, colour sliders (saturation, warmth, hue shift) and the
 * vignette (strength, size, softness, colour). One component for every host
 * (block edge rail flyout, full-pane dock section, floating window), wired
 * through panelBags.ts.
 *
 * Editing previews through the mood store's live value (`setLive`: no map
 * re-render per slider tick) and saves once when the edit ends (`commit`).
 * The panel itself re-renders per tick (it follows `subscribeLive`), which is
 * cheap. Any slider edit selects Custom.
 */

import type { TargetedKeyboardEvent, TargetedPointerEvent, VNode } from 'preact';
import type { MapMood, MoodPresetId } from '#types/core/mood.types';

import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useMoodStore } from '../../context/MoodContext';
import { MOOD_NONE, MOOD_PRESETS, MOOD_PRESET_ORDER, VIGNETTE_SWATCHES, presetLabel } from '../../mood/moodPresets';
import { MOOD_RANGES, editMood, isMoodNeutral, isMoodNone, sameMoodValues, snapDetent } from '../../mood/moodNormalize';
import type { MoodPatch } from '../../mood/moodNormalize';
import { composeMoodMatrix, toFeColorMatrixValues } from '../../mood/moodMatrix';
import { vignetteCss } from '../../mood/moodVignette';
import { moodSummary } from '../../mood/moodSummary';
import { Icon } from '../shared/Icon';
import { tooltipRef } from '../shared/obsidianTooltip';
import { useApp } from '../../context/AppContext';

/** Rail, ribbon and dock icon of the Mood panel */
const MOOD_ICON = 'lucide-sun-moon';

/** Two taps on a slider's thumb within this many ms reset it */
const DOUBLE_TAP_MS = 350;

/** Thumb width in scss/_mood.scss, and how far from its centre a tap still counts as on it */
const THUMB_PX = 16;
const THUMB_HIT_PX = 22;

/** A press that moves further than this before release is a drag, not a tap */
const TAP_SLOP_PX = 4;

/** Vignette swatch names, in VIGNETTE_SWATCHES order */
const SWATCH_LABELS: readonly string[] = ['Black', 'Sepia', 'Deep blue', 'Blood red', 'Plum'];

/** How long after a level or theme change the chips redraw (the map repaints first) */
const THUMB_REPAINT_MS = 150;

/** Per-mount suffix so two panels never share chip filter ids */
let chipFilterSerial = 0;

function signed(v: number): string {
  return v > 0 ? `+${v}` : String(v);
}

// ---------------------------------------------------------------------------
// On/off switch (shared by the panel header and the collapsed dock header)
// ---------------------------------------------------------------------------

// No authored aria-label: tooltipRef writes the tooltip text into it, and
// Obsidian shows the aria-label as the tooltip
const MoodSwitch = (): VNode => {
  const store = useMoodStore();
  const { enabled, setEnabled } = store;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      className={`windrose-mood-switch interactive-child${enabled ? ' is-on' : ''}`}
      onClick={(e) => { e.stopPropagation(); setEnabled(!enabled); }}
      ref={tooltipRef(enabled ? 'Switch mood off' : 'Switch mood on')}
    >
      <span className="windrose-mood-switch-knob" />
    </button>
  );
};

/**
 * Reset = None: at the root this deletes the key; at a sub-hex level it
 * saves an explicit None override (commit/withOwnMood decide which).
 * Disabled while there is nothing to reset.
 */
function useMoodReset(): { reset: () => void; disabled: boolean } {
  const store = useMoodStore();
  const { resolved, isSubHex } = store;
  return {
    reset: () => store.commit({ ...MOOD_NONE, vignette: { ...MOOD_NONE.vignette } }),
    disabled: isMoodNone(resolved.mood) && (resolved.source === 'default' || (isSubHex && resolved.source === 'own')),
  };
}

const MoodResetButton = (): VNode => {
  const { reset, disabled } = useMoodReset();
  return (
    <button
      type="button"
      className="windrose-mood-icon-btn interactive-child"
      onClick={(e) => { e.stopPropagation(); reset(); }}
      disabled={disabled}
      ref={tooltipRef('Reset to none')}
    >
      <Icon icon="lucide-rotate-ccw" size={14} />
    </button>
  );
};

interface MoodDockHeaderProps {
  /** The section is collapsed: show the one-line summary; expanded: the reset button */
  showSummary: boolean;
}

/** Full-pane dock header extra: summary (collapsed) or reset (expanded), plus the switch */
const MoodDockHeader = ({ showSummary }: MoodDockHeaderProps): VNode => {
  const { resolved, enabled } = useMoodStore();
  const summary = moodSummary(resolved.mood, { enabled, inherited: resolved.source === 'parent' });
  return (
    <span className="windrose-mood-dock-header">
      {showSummary
        ? <span className="windrose-mood-summary" ref={tooltipRef(summary)}>{summary}</span>
        : <MoodResetButton />}
      <MoodSwitch />
    </span>
  );
};

// ---------------------------------------------------------------------------
// Slider
// ---------------------------------------------------------------------------

interface MoodSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  /** Value a label tap or a double tap restores; also the detent centre */
  resetValue: number;
  /** Snap to resetValue within this distance while dragging */
  detent?: number;
  format: (v: number) => string;
  /** commit = false: live preview; true: the edit ended, save it */
  onChange: (v: number, commit: boolean) => void;
  disabled?: boolean;
}

const MoodSlider = ({ label, value, min, max, resetValue, detent, format, onChange, disabled }: MoodSliderProps): VNode => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const lastTapRef = useRef(0);
  const resetTimerRef = useRef<number | null>(null);
  /** Last previewed value (a drag or a held key) not yet saved */
  const pendingRef = useRef<number | null>(null);
  /** The level (store.getLevelKey) the pending edit started on */
  const pendingLevelRef = useRef('');
  /** The shown level changed under a held key: ignore its auto-repeat until release */
  const dropRepeatRef = useRef(false);

  // A pending edit belongs to the level it started on. Once the shown level
  // changes (sub-hex dive or exit mid-edit) it is dropped, never saved onto
  // the new level.
  const { getLevelKey } = useMoodStore();
  const levelRef = useRef(getLevelKey);
  levelRef.current = getLevelKey;
  const setPending = (v: number): void => {
    if (pendingRef.current == null) pendingLevelRef.current = levelRef.current();
    pendingRef.current = v;
  };
  /** Clears and returns false when the pending edit started on another level */
  const pendingIsCurrent = (): boolean => {
    if (pendingRef.current != null && pendingLevelRef.current !== levelRef.current()) pendingRef.current = null;
    return pendingRef.current != null;
  };
  const pendingIsCurrentRef = useRef(pendingIsCurrent);
  pendingIsCurrentRef.current = pendingIsCurrent;

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const read = (el: HTMLInputElement): number => {
    let v = Number(el.value);
    if (detent != null) v = snapDetent(v, resetValue, detent);
    if (String(v) !== el.value) el.value = String(v);
    return v;
  };
  const readRef = useRef(read);
  readRef.current = read;

  // The save MUST hang off a native `change` listener: preact/compat is in
  // this bundle and rewrites an `onChange` prop on a range input to `oninput`,
  // which would save, and re-render the map, on every tick of a drag (see
  // useLiveInputCommit in OutlineLayer.tsx).
  useEffect((): (() => void) | undefined => {
    const el = inputRef.current;
    if (el == null) return undefined;
    const handleChange = (): void => {
      // A drag that ends on another level than it started on is dropped
      const stale = pendingRef.current != null && !pendingIsCurrentRef.current();
      pendingRef.current = null;
      if (!stale) onChangeRef.current(readRef.current(el), true);
    };
    el.addEventListener('change', handleChange);
    return () => {
      el.removeEventListener('change', handleChange);
      if (resetTimerRef.current != null) window.clearTimeout(resetTimerRef.current);
      // Closed mid-edit (a drag or a held key): save the previewed value,
      // unless the shown level changed since the edit began
      if (pendingIsCurrentRef.current() && pendingRef.current != null) onChangeRef.current(pendingRef.current, true);
    };
  }, []);

  const handleInput = (el: HTMLInputElement): void => {
    const v = read(el);
    pendingIsCurrent();
    setPending(v);
    onChange(v, false);
  };

  const reset = (): void => onChange(resetValue, true);

  const handleKeyDown = (e: TargetedKeyboardEvent<HTMLInputElement>): void => {
    let next: number | null = null;
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowUp': next = value + 1; break;
      case 'ArrowLeft':
      case 'ArrowDown': next = value - 1; break;
      case 'PageUp': next = value + 10; break;
      case 'PageDown': next = value - 10; break;
      case 'Home': next = min; break;
      case 'End': next = max; break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (pendingRef.current != null && !pendingIsCurrent()) dropRepeatRef.current = true;
    if (dropRepeatRef.current && e.repeat) return;
    const clamped = Math.min(max, Math.max(min, next));
    if (clamped === value) return;
    // Live only while the key is down (auto-repeat included); saved once
    // on key release or blur, so a held key never re-renders the map
    setPending(clamped);
    onChange(clamped, false);
  };

  const commitPending = (): void => {
    dropRepeatRef.current = false;
    if (!pendingIsCurrent()) return;
    const pending = pendingRef.current;
    if (pending == null) return;
    pendingRef.current = null;
    onChange(pending, true);
  };

  // Obsidian mobile opens a sidebar on a sideways swipe that bubbles up to
  // the workspace, so a touch drag on the slider must stop here (as in
  // ColorPicker.tsx). The native slider still gets the touch.
  const stopTouch = (e: Event): void => e.stopPropagation();

  // Only a tap on the thumb counts towards a double tap: a press that lands
  // on the track moves the value, and a press that moves is a drag. Where the
  // press landed, or null when it missed the thumb.
  const thumbPressRef = useRef<{ x: number; y: number } | null>(null);
  const handlePointerDown = (e: TargetedPointerEvent<HTMLInputElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect();
    const thumbX = rect.left + THUMB_PX / 2 + ((value - min) / (max - min)) * (rect.width - THUMB_PX);
    thumbPressRef.current = Math.abs(e.clientX - thumbX) <= THUMB_HIT_PX ? { x: e.clientX, y: e.clientY } : null;
  };

  // Double tap: reset after the second release, once the native change
  // (which commits the tapped value) has run
  const handlePointerUp = (e: TargetedPointerEvent<HTMLInputElement>): void => {
    const press = thumbPressRef.current;
    thumbPressRef.current = null;
    const tapped = press != null && Math.hypot(e.clientX - press.x, e.clientY - press.y) <= TAP_SLOP_PX;
    if (!tapped) {
      lastTapRef.current = 0;
      return;
    }
    const now = performance.now();
    if (now - lastTapRef.current < DOUBLE_TAP_MS) {
      lastTapRef.current = 0;
      if (resetTimerRef.current != null) window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = window.setTimeout(() => { resetTimerRef.current = null; reset(); }, 0);
    } else {
      lastTapRef.current = now;
    }
  };

  const centred = min < 0;
  const centrePct = ((resetValue - min) / (max - min)) * 100;

  return (
    <div className={`windrose-mood-slider${centred ? ' is-centred' : ''}`}>
      <div className="windrose-mood-slider-head">
        <button
          type="button"
          className="windrose-mood-slider-label interactive-child"
          onClick={reset}
          disabled={disabled}
          ref={tooltipRef(`Reset ${label.toLowerCase()}`)}
        >
          {label}
        </button>
        <span className="windrose-mood-slider-value">{format(value)}</span>
      </div>
      <input
        ref={inputRef}
        type="range"
        className="windrose-mood-range"
        min={min}
        max={max}
        step={1}
        value={value}
        disabled={disabled}
        aria-label={label}
        aria-valuetext={format(value)}
        style={centred ? { '--mood-centre': `${centrePct}%` } : undefined}
        onInput={(e) => handleInput(e.currentTarget)}
        onKeyDown={handleKeyDown}
        onKeyUp={commitPending}
        onBlur={commitPending}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onTouchStart={stopTouch}
        onTouchMove={stopTouch}
        onTouchEnd={stopTouch}
      />
    </div>
  );
};

// ---------------------------------------------------------------------------
// Chip thumbnails
// ---------------------------------------------------------------------------

/** Draw the main canvas, cover-cropped, into each chip canvas */
function drawThumbnails(source: HTMLCanvasElement | null, targets: Iterable<HTMLCanvasElement>): void {
  if (source == null || source.width === 0 || source.height === 0) return;
  for (const target of targets) {
    const cssW = target.clientWidth;
    const cssH = target.clientHeight;
    if (cssW === 0 || cssH === 0) continue;
    const dpr = target.ownerDocument.defaultView?.devicePixelRatio ?? 1;
    const w = Math.round(cssW * dpr);
    const h = Math.round(cssH * dpr);
    if (target.width !== w) target.width = w;
    if (target.height !== h) target.height = h;
    const ctx = target.getContext('2d');
    if (ctx == null) continue;
    // Cover crop around the centre of the map view
    const scale = Math.max(w / source.width, h / source.height);
    const sw = w / scale;
    const sh = h / scale;
    const sx = (source.width - sw) / 2;
    const sy = (source.height - sh) / 2;
    ctx.clearRect(0, 0, w, h);
    try {
      ctx.drawImage(source, sx, sy, sw, sh, 0, 0, w, h);
    } catch {
      // A canvas that cannot be drawn leaves a plain chip
    }
  }
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

interface MoodPanelProps {
  /** The main map canvas, drawn into the preset chips */
  getMapCanvas?: (() => HTMLCanvasElement | null) | undefined;
  /** 'dock': the dock header already carries the label and switch */
  variant?: 'rail' | 'dock' | 'floating';
}

const MoodPanel = ({ getMapCanvas, variant = 'rail' }: MoodPanelProps): VNode => {
  const store = useMoodStore();
  const { resolved, enabled, isSubHex } = store;

  // The live mood, followed per slider tick (panel-local re-render only)
  const [draft, setDraft] = useState<MapMood>(() => store.getLive());
  useEffect(() => {
    setDraft(store.getLive());
    return store.subscribeLive(setDraft);
  }, [store]);

  // An edit that changes no value keeps the current preset (a label tap on a
  // slider already at its reset value, the selected swatch clicked again);
  // an edit that leaves nothing on screen saves None, not a neutral Custom
  const apply = useCallback((patch: MoodPatch, commit: boolean): void => {
    const saved = store.resolved.mood;
    const next = editMood(store.getLive(), patch);
    if (!commit) {
      store.setLive(sameMoodValues(next, saved) ? saved : next);
      return;
    }
    if (sameMoodValues(next, saved)) {
      store.setLive(saved);
      return;
    }
    store.commit(isMoodNeutral(next) ? { ...MOOD_NONE, vignette: { ...MOOD_NONE.vignette } } : next);
  }, [store]);

  // Custom vignette colour: previewed per `input`, saved on the native
  // `change` (the picker closing) for the same preact/compat reason as the
  // sliders. Blur saves only a preview that is still pending, so a focus
  // change alone never turns a preset into Custom.
  const colorInputRef = useRef<HTMLInputElement | null>(null);
  const pendingColorRef = useRef<string | null>(null);
  const applyRef = useRef(apply);
  applyRef.current = apply;
  useEffect((): (() => void) | undefined => {
    const el = colorInputRef.current;
    if (el == null) return undefined;
    const commitColor = (): void => {
      const color = pendingColorRef.current;
      if (color == null) return;
      pendingColorRef.current = null;
      applyRef.current({ vignette: { color } }, true);
    };
    const handleChange = (): void => {
      pendingColorRef.current = el.value;
      commitColor();
    };
    el.addEventListener('change', handleChange);
    el.addEventListener('blur', commitColor);
    return () => {
      el.removeEventListener('change', handleChange);
      el.removeEventListener('blur', commitColor);
    };
  }, []);
  const previewColor = (color: string): void => {
    pendingColorRef.current = color;
    apply({ vignette: { color } }, false);
  };

  const pickPreset = (id: MoodPresetId): void => {
    if (id === 'custom') {
      // From None, Custom is reached by editing a slider: a neutral Custom
      // mood would change nothing yet save a key and light the rail dot
      const live = store.getLive();
      if (live.preset !== 'custom' && !isMoodNone(live)) store.commit(editMood(live, {}));
      return;
    }
    const preset = MOOD_PRESETS[id];
    store.commit({ ...preset, vignette: { ...preset.vignette } });
  };


  // Chip filters: one feColorMatrix per preset; Custom follows the draft
  const [chipSerial] = useState(() => ++chipFilterSerial);
  const chipFilterBase = `${store.filterId !== '' ? store.filterId : 'windrose-mood'}-chip${chipSerial}`;
  const presetMatrices = useMemo(() => {
    const out: Partial<Record<MoodPresetId, string>> = {};
    for (const id of MOOD_PRESET_ORDER) {
      if (id !== 'custom') out[id] = toFeColorMatrixValues(composeMoodMatrix(MOOD_PRESETS[id]));
    }
    return out;
  }, []);
  // Custom shows the current values in full (picking it from a preset keeps
  // them); from None there is nothing to show yet
  const customMatrix = toFeColorMatrixValues(composeMoodMatrix(draft));
  const customMood = isMoodNone(draft) ? null : draft;
  const customUnavailable = isMoodNone(draft);

  const chipCanvases = useRef(new Map<MoodPresetId, HTMLCanvasElement>());
  const refreshThumbnails = useCallback((): void => {
    drawThumbnails(getMapCanvas?.() ?? null, chipCanvases.current.values());
  }, [getMapCanvas]);
  useEffect(() => {
    // After layout, so the chip canvases have their size
    const win = activeWindow;
    const raf = win.requestAnimationFrame(refreshThumbnails);
    return () => win.cancelAnimationFrame(raf);
  }, [refreshThumbnails]);
  // The map repaints after a level change or a theme change; redraw the
  // chips once it has
  const app = useApp();
  const shownLevel = store.getLevelKey();
  const [themeSerial, setThemeSerial] = useState(0);
  useEffect(() => {
    const ref = app.workspace.on('css-change', () => setThemeSerial(n => n + 1));
    return () => app.workspace.offref(ref);
  }, [app]);
  const firstRefreshRef = useRef(true);
  useEffect((): (() => void) | undefined => {
    if (firstRefreshRef.current) {
      firstRefreshRef.current = false;
      return undefined;
    }
    const win = activeWindow;
    const timer = win.setTimeout(refreshThumbnails, THUMB_REPAINT_MS);
    return () => win.clearTimeout(timer);
  }, [shownLevel, themeSerial, refreshThumbnails]);

  const colorIsSwatch = VIGNETTE_SWATCHES.includes(draft.vignette.color);
  const hasThumbs = getMapCanvas != null;

  return (
    <div className={`windrose-mood windrose-mood-${variant}${enabled ? '' : ' is-off'}`}>
      <svg className="windrose-mood-chip-filters" width="0" height="0" aria-hidden="true" focusable="false">
        {MOOD_PRESET_ORDER.map(id => (
          <filter key={id} id={`${chipFilterBase}-${id}`} color-interpolation-filters="sRGB">
            <feColorMatrix type="matrix" values={id === 'custom' ? customMatrix : presetMatrices[id]} />
          </filter>
        ))}
      </svg>

      {/* The dock header carries the switch and reset; a floating window
          already shows the title in its own header */}
      {variant !== 'dock' && (
        <div className="windrose-mood-header">
          {variant === 'rail' && <span className="windrose-mood-title">Mood</span>}
          <MoodSwitch />
          <MoodResetButton />
        </div>
      )}

      {resolved.source === 'parent' && (
        <div className="windrose-mood-inherit">
          <span>From parent map</span>
          <button type="button" className="windrose-mood-text-btn interactive-child" onClick={store.override}>
            Override
          </button>
        </div>
      )}
      {isSubHex && resolved.source === 'own' && (
        <div className="windrose-mood-inherit">
          <span>Own mood</span>
          <button type="button" className="windrose-mood-text-btn interactive-child" onClick={() => store.commit(null)}>
            Use parent&apos;s
          </button>
        </div>
      )}

      <div className="windrose-mood-chips" role="radiogroup" aria-label="Mood preset" onPointerEnter={refreshThumbnails}>
        {MOOD_PRESET_ORDER.map(id => {
          const selected = draft.preset === id;
          const isCustom = id === 'custom';
          const chipMood = isCustom ? customMood : MOOD_PRESETS[id];
          const vignette = chipMood != null ? vignetteCss(chipMood.vignette) : null;
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={selected}
              className={`windrose-mood-chip interactive-child${selected ? ' is-selected' : ''}${isCustom ? ' windrose-mood-chip-custom' : ''}`}
              onClick={() => pickPreset(id)}
              disabled={isCustom && customUnavailable}
              ref={isCustom ? tooltipRef(customUnavailable ? 'Move a slider to start a custom mood' : 'Custom') : undefined}
            >
              <span className={`windrose-mood-chip-thumb${hasThumbs ? '' : ' is-plain'}`}>
                {hasThumbs && (
                  <canvas
                    ref={(el) => {
                      if (el != null) chipCanvases.current.set(id, el);
                      else chipCanvases.current.delete(id);
                    }}
                    style={{ filter: `url(#${chipFilterBase}-${id})` }}
                  />
                )}
                {vignette != null && <span className="windrose-mood-chip-vignette" style={{ background: vignette }} />}
              </span>
              <span className="windrose-mood-chip-label">{presetLabel(id)}</span>
            </button>
          );
        })}
      </div>

      <div className="windrose-mood-section">
        <MoodSlider
          label="Saturation"
          value={draft.saturation}
          min={MOOD_RANGES.saturation.min}
          max={MOOD_RANGES.saturation.max}
          resetValue={0}
          detent={3}
          format={signed}
          onChange={(v, commit) => apply({ saturation: v }, commit)}
        />
        <MoodSlider
          label="Warmth"
          value={draft.warmth}
          min={MOOD_RANGES.warmth.min}
          max={MOOD_RANGES.warmth.max}
          resetValue={0}
          detent={3}
          format={signed}
          onChange={(v, commit) => apply({ warmth: v }, commit)}
        />
        <MoodSlider
          label="Hue shift"
          value={draft.hue}
          min={MOOD_RANGES.hue.min}
          max={MOOD_RANGES.hue.max}
          resetValue={0}
          detent={5}
          format={(v) => `${signed(v)}°`}
          onChange={(v, commit) => apply({ hue: v }, commit)}
        />
      </div>

      <div className="windrose-mood-section">
        <span className="windrose-mood-section-label">Vignette</span>
        <MoodSlider
          label="Strength"
          value={draft.vignette.strength}
          min={MOOD_RANGES.strength.min}
          max={MOOD_RANGES.strength.max}
          resetValue={MOOD_NONE.vignette.strength}
          format={String}
          onChange={(v, commit) => apply({ vignette: { strength: v } }, commit)}
        />
        <MoodSlider
          label="Edge size"
          value={draft.vignette.size}
          min={MOOD_RANGES.size.min}
          max={MOOD_RANGES.size.max}
          resetValue={MOOD_NONE.vignette.size}
          format={String}
          onChange={(v, commit) => apply({ vignette: { size: v } }, commit)}
        />
        <MoodSlider
          label="Softness"
          value={draft.vignette.softness}
          min={MOOD_RANGES.softness.min}
          max={MOOD_RANGES.softness.max}
          resetValue={MOOD_NONE.vignette.softness}
          format={String}
          onChange={(v, commit) => apply({ vignette: { softness: v } }, commit)}
        />
        <span className="windrose-mood-colors-label">Colour</span>
        <div className="windrose-mood-colors" role="radiogroup" aria-label="Vignette colour">
          {VIGNETTE_SWATCHES.map((color, i) => {
            const selected = draft.vignette.color === color;
            const name = SWATCH_LABELS[i] ?? color;
            return (
              <button
                key={color}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={name}
                className={`windrose-mood-swatch interactive-child${selected ? ' is-selected' : ''}`}
                style={{ background: color }}
                onClick={() => apply({ vignette: { color } }, true)}
                ref={tooltipRef(name)}
              />
            );
          })}
          <label
            className={`windrose-mood-swatch windrose-mood-swatch-custom${colorIsSwatch ? '' : ' is-selected'}`}
            ref={tooltipRef('Custom colour')}
          >
            <input
              ref={colorInputRef}
              type="color"
              aria-label="Custom colour"
              value={draft.vignette.color}
              onInput={(e) => previewColor(e.currentTarget.value)}
            />
          </label>
        </div>
      </div>
    </div>
  );
};

export { MoodPanel, MoodDockHeader, MOOD_ICON };
export type { MoodPanelProps };
