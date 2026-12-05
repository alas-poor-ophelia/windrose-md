/**
 * MoodLayer.tsx
 *
 * The live mood of the shown map: the SVG colour filter the map content
 * takes, and the screen-space vignette over the viewport.
 *
 * - The filter is one `<feColorMatrix type="matrix">` in a zero-size hidden
 *   SVG, id `store.filterId`. The filtered elements (MapCanvas's content
 *   group, the weather SVG) point at it through `useMoodFilterStyle()`.
 * - The vignette is a div spanning its positioned parent (MapCanvas places
 *   it over the viewport, outside the panned/zoomed content), so it never
 *   pans or zooms with the map. Its left and right edges stop at the map
 *   chrome that covers the viewport's sides (the block edge rail and its
 *   open flyout, the full-pane tile drawer), so it is centred on the map
 *   the user can see.
 * - Slider ticks arrive through `subscribeLive` and are written straight
 *   into the matrix `values` and the vignette background: no Preact render
 *   per tick.
 * - On/off: the matrix crossfades between the mood matrix and the identity
 *   in requestAnimationFrame over FADE_MS (exact, the filter is linear);
 *   the vignette fades by a CSS opacity transition. Both are instant under
 *   prefers-reduced-motion.
 *
 * Static presentation lives in scss/_mood-canvas.scss.
 */

import type { VNode } from 'preact';
import type { MapMood, MoodMatrix } from '#types/core/mood.types';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { useMoodStore } from '../../context/MoodContext';
import { IDENTITY, composeMoodMatrix, lerpMatrix, toFeColorMatrixValues } from '../../mood/moodMatrix';
import { isMoodNone } from '../../mood/moodNormalize';
import { vignetteCss } from '../../mood/moodVignette';

/** On/off crossfade length (matrix rAF fade; the vignette's CSS transition matches it) */
const FADE_MS = 200;
/** useMoodFilterStyle keeps the filter on this much past the fade, so the last frame lands first */
const FADE_HOLD_MARGIN_MS = 50;

function prefersReducedMotion(win: Window | null | undefined): boolean {
  return win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/** The colour matrix of a mood (the identity for None) */
function moodMatrixOf(mood: MapMood): MoodMatrix {
  return isMoodNone(mood) ? IDENTITY : composeMoodMatrix(mood);
}

/** Chrome that can cover a side of the map viewport */
const OCCLUDER_SELECTOR = '.windrose-edge-rail-root, .windrose-edge-rail-drawer.is-open, .windrose-right-group > .windrose-tile-drawer';

/**
 * Left/right insets (px) of the part of `box` not covered by side chrome
 * inside the same map container
 */
function visibleInsets(el: HTMLElement): { left: number; right: number } {
  const box = el.getBoundingClientRect();
  let left = box.left;
  let right = box.right;
  const root = el.closest('.windrose-container');
  if (root == null || box.width <= 0) return { left: 0, right: 0 };
  // Left to right, so a flyout next to the rail extends the rail's inset
  const rects = Array.from(root.querySelectorAll<HTMLElement>(OCCLUDER_SELECTOR), occ => occ.getBoundingClientRect())
    .sort((a, b) => a.left - b.left);
  for (const r of rects) {
    if (r.width <= 0 || r.bottom <= box.top || r.top >= box.bottom) continue;
    if (r.left <= left + 1 && r.right > left) left = Math.max(left, r.right);
    else if (r.right >= right - 1 && r.left < right) right = Math.min(right, r.left);
  }
  // Never shrink the vignette to less than a third of the viewport
  if (right - left < box.width / 3) return { left: 0, right: 0 };
  return { left: Math.round(left - box.left), right: Math.round(box.right - right) };
}

/** Matrix entries closer than this to the identity count as no colour change */
const IDENTITY_EPSILON = 1e-9;

/**
 * True when the mood changes colours. A vignette-only mood, or a Custom
 * mood with saturation, warmth and hue all 0, has the identity matrix and
 * needs no filter (the vignette div is independent of it).
 */
function moodRecolours(mood: MapMood): boolean {
  if (isMoodNone(mood)) return false;
  const m = composeMoodMatrix(mood);
  return m.some((v, i) => Math.abs(v - (IDENTITY[i] ?? 0)) > IDENTITY_EPSILON);
}

/**
 * The CSS `filter` value for an element that shows map content:
 * `url(#<filterId>)` while the live mood changes colours and is switched on
 * (and through the off-fade), undefined otherwise, so an idle map, or one
 * with only a vignette, pays nothing per frame.
 * Re-renders only when that answer flips, never per slider tick.
 */
function useMoodFilterStyle(): string | undefined {
  const { filterId, enabled, getLive, subscribeLive } = useMoodStore();

  const [liveActive, setLiveActive] = useState(() => moodRecolours(getLive()));
  useLayoutEffect(() => {
    setLiveActive(moodRecolours(getLive()));
    return subscribeLive(mood => setLiveActive(moodRecolours(mood)));
  }, [getLive, subscribeLive]);

  // Keep the filter through the off-fade; the matrix is the identity by then
  const [fadingOut, setFadingOut] = useState(false);
  const wasEnabledRef = useRef(enabled);
  useLayoutEffect(() => {
    const wasEnabled = wasEnabledRef.current;
    wasEnabledRef.current = enabled;
    if (enabled || !wasEnabled || prefersReducedMotion(window)) {
      setFadingOut(false);
      return undefined;
    }
    setFadingOut(true);
    const timer = window.setTimeout(() => setFadingOut(false), FADE_MS + FADE_HOLD_MARGIN_MS);
    return () => window.clearTimeout(timer);
  }, [enabled]);

  if (filterId === '' || !liveActive || !(enabled || fadingOut)) return undefined;
  return `url(#${filterId})`;
}

/** The mood's SVG filter and screen-space vignette (one per mounted map) */
function MoodLayer(): VNode {
  const { filterId, enabled, getLive, subscribeLive } = useMoodStore();

  const matrixRef = useRef<SVGFEColorMatrixElement | null>(null);
  const vignetteRef = useRef<HTMLDivElement | null>(null);
  /** The live mood's matrix (fade target while on) */
  const moodMatrixRef = useRef<MoodMatrix>(IDENTITY);
  /** 0 = identity, 1 = the mood matrix */
  const mixRef = useRef(enabled ? 1 : 0);

  const writeMatrixRef = useRef((): void => {
    const el = matrixRef.current;
    if (el == null) return;
    const mix = mixRef.current;
    const target = moodMatrixRef.current;
    const m = mix >= 1 ? target : mix <= 0 ? IDENTITY : lerpMatrix(IDENTITY, target, mix);
    el.setAttribute('values', toFeColorMatrixValues(m));
  });

  // Live values: written imperatively, no re-render per slider tick
  useLayoutEffect(() => {
    const apply = (mood: MapMood): void => {
      moodMatrixRef.current = moodMatrixOf(mood);
      writeMatrixRef.current();
      const vignette = vignetteRef.current;
      if (vignette != null) {
        vignette.style.background = (isMoodNone(mood) ? null : vignetteCss(mood.vignette)) ?? 'none';
      }
    };
    apply(getLive());
    return subscribeLive(apply);
  }, [getLive, subscribeLive, filterId]);

  // Keep the vignette on the visible map: re-measure when the map, the rail
  // flyout or the tile drawer change size or open/close
  useLayoutEffect((): (() => void) | undefined => {
    const el = vignetteRef.current;
    const root = el?.closest('.windrose-container');
    if (el == null || root == null) return undefined;
    const win = el.ownerDocument.defaultView ?? window;
    let raf: number | null = null;
    const measure = (): void => {
      raf = null;
      const { left, right } = visibleInsets(el.parentElement ?? el);
      el.style.left = `${left}px`;
      el.style.right = `${right}px`;
    };
    const schedule = (): void => {
      raf ??= win.requestAnimationFrame(measure);
    };
    measure();
    const resize = new win.ResizeObserver(schedule);
    if (el.parentElement != null) resize.observe(el.parentElement);
    const observeOccluders = (): void => {
      for (const occ of Array.from(root.querySelectorAll<HTMLElement>(`${OCCLUDER_SELECTOR}, .windrose-edge-rail-drawer`))) resize.observe(occ);
    };
    observeOccluders();
    // Flyouts open by class change; drawers mount and unmount
    const mutations = new win.MutationObserver(() => { observeOccluders(); schedule(); });
    mutations.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    return () => {
      resize.disconnect();
      mutations.disconnect();
      if (raf != null) win.cancelAnimationFrame(raf);
    };
  }, [filterId]);

  // On/off crossfade between the mood matrix and the identity
  useLayoutEffect(() => {
    const target = enabled ? 1 : 0;
    const start = mixRef.current;
    const win = matrixRef.current?.ownerDocument.defaultView ?? window;
    if (start === target || prefersReducedMotion(win)) {
      mixRef.current = target;
      writeMatrixRef.current();
      return undefined;
    }
    // A reversal mid-fade runs only the remaining distance
    const duration = FADE_MS * Math.abs(target - start);
    let t0: number | null = null;
    let rafId: number | null = null;
    const tick = (now: number): void => {
      t0 ??= now;
      const p = Math.min(1, (now - t0) / duration);
      mixRef.current = start + (target - start) * p;
      writeMatrixRef.current();
      rafId = p < 1 ? win.requestAnimationFrame(tick) : null;
    };
    rafId = win.requestAnimationFrame(tick);
    return () => {
      if (rafId != null) win.cancelAnimationFrame(rafId);
    };
  }, [enabled]);

  if (filterId === '') return <></>;

  return (
    <>
      <svg className="windrose-mood-defs" width="0" height="0" aria-hidden="true" focusable="false">
        <filter id={filterId} x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
          <feColorMatrix ref={matrixRef} type="matrix" />
        </filter>
      </svg>
      <div ref={vignetteRef} className={`windrose-mood-vignette${enabled ? '' : ' is-off'}`} aria-hidden="true" />
    </>
  );
}

export { MoodLayer, useMoodFilterStyle };
