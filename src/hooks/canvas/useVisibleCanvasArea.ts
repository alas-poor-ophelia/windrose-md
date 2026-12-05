/**
 * useVisibleCanvasArea.ts
 *
 * The part of the canvas container a floating card can use without being
 * covered or cut off: the container clipped by its clipping ancestors (up to
 * the map's root container), minus the map chrome that sits over the canvas.
 * That chrome is the block-mode edge rail and its open flyout, and the tile
 * drawer with its panel (it floats over the canvas in full-pane view and opens
 * as a top sheet over the map on a phone).
 *
 * Re-measured when the container or the chrome resizes, when the chrome opens
 * or folds (class changes, end of its transitions), and on window resize.
 */

import type { RefObject } from 'preact';
import { useLayoutEffect, useState } from 'preact/hooks';

/** A rectangle by its edges, in CSS px */
interface AreaRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Map chrome drawn over (or squeezing) the canvas */
const CHROME_SELECTOR = '.windrose-edge-rail, .windrose-edge-rail-drawer, .windrose-tile-drawer, .windrose-tile-panel-layer';

/** Below this clear size the card uses the whole clipped container instead (covering chrome beats vanishing) */
const MIN_CLEAR_WIDTH = 120;
const MIN_CLEAR_HEIGHT = 80;

const areaOf = (r: AreaRect): number => Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top);

/**
 * Removes each obstruction from the area by keeping the largest of the four
 * strips beside it (left, right, above, below). An edge rail leaves the part
 * to its right; a top sheet leaves the part below it.
 */
function clearOfObstructions(area: AreaRect, obstructions: AreaRect[]): AreaRect {
  let clear = area;
  for (const o of obstructions) {
    if (o.right <= clear.left || o.left >= clear.right || o.bottom <= clear.top || o.top >= clear.bottom) continue;
    const strips: AreaRect[] = [
      { ...clear, right: Math.min(clear.right, o.left) },
      { ...clear, left: Math.max(clear.left, o.right) },
      { ...clear, bottom: Math.min(clear.bottom, o.top) },
      { ...clear, top: Math.max(clear.top, o.bottom) },
    ];
    clear = strips.reduce((best, s) => (areaOf(s) > areaOf(best) ? s : best));
  }
  return clear;
}

const isShown = (el: Element): boolean => {
  const style = getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
};

/** The visible, unobstructed part of `container`, in its own padding-box coordinates */
function measureVisibleArea(container: HTMLElement): AreaRect | null {
  const box = container.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return null;
  let area: AreaRect = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
  const root = container.closest('.windrose-container');
  for (let el = container.parentElement; el != null; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
      const clip = el.getBoundingClientRect();
      area = {
        left: Math.max(area.left, clip.left), top: Math.max(area.top, clip.top),
        right: Math.min(area.right, clip.right), bottom: Math.min(area.bottom, clip.bottom),
      };
    }
    if (el === root) break;
  }
  const scope = container.closest('.windrose-canvas-wrapper') ?? container;
  const chrome = [...scope.querySelectorAll(CHROME_SELECTOR)]
    .filter(el => !el.contains(container) && isShown(el))
    .map(el => el.getBoundingClientRect())
    .filter(r => r.width > 1 && r.height > 1);
  const clear = clearOfObstructions(area, chrome);
  const use = clear.right - clear.left >= MIN_CLEAR_WIDTH && clear.bottom - clear.top >= MIN_CLEAR_HEIGHT ? clear : area;
  const dx = box.left + container.clientLeft;
  const dy = box.top + container.clientTop;
  return { left: use.left - dx, top: use.top - dy, right: use.right - dx, bottom: use.bottom - dy };
}

const sameArea = (a: AreaRect | null, b: AreaRect | null): boolean =>
  a === b || (a != null && b != null &&
    Math.round(a.left) === Math.round(b.left) && Math.round(a.top) === Math.round(b.top) &&
    Math.round(a.right) === Math.round(b.right) && Math.round(a.bottom) === Math.round(b.bottom));

/**
 * The visible, unobstructed area of the positioned parent of `ref`'s element
 * (its offsetParent; the parent element for an SVG overlay), in that parent's
 * coordinates. Null while inactive or before the element mounts.
 */
function useVisibleCanvasArea(ref: RefObject<Element>, active: boolean): AreaRect | null {
  const [area, setArea] = useState<AreaRect | null>(null);

  useLayoutEffect(() => {
    const el = active ? ref.current : null;
    const container = el?.instanceOf(HTMLElement) === true ? el.offsetParent : el?.parentElement;
    if (container?.instanceOf(HTMLElement) !== true) {
      setArea(null);
      return undefined;
    }
    const win = container.ownerDocument.defaultView ?? window;
    const scope = container.closest('.windrose-canvas-wrapper') ?? container;

    let frame: number | null = null;
    const observed = new Set<Element>();
    const resizes = new ResizeObserver(() => schedule());
    const observe = (el: Element): void => {
      if (observed.has(el)) return;
      observed.add(el);
      resizes.observe(el);
    };
    const update = (): void => {
      frame = null;
      const next = measureVisibleArea(container);
      setArea(prev => (sameArea(prev, next) ? prev : next));
      // Chrome mounted since the last pass (a drawer opened) is watched too
      scope.querySelectorAll(CHROME_SELECTOR).forEach(observe);
    };
    function schedule(): void {
      frame ??= win.requestAnimationFrame(update);
    }

    observe(container);
    observe(scope);
    const mutations = new MutationObserver(schedule);
    mutations.observe(scope, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    scope.addEventListener('transitionend', schedule);
    win.addEventListener('resize', schedule);
    update();

    return () => {
      if (frame != null) win.cancelAnimationFrame(frame);
      resizes.disconnect();
      mutations.disconnect();
      scope.removeEventListener('transitionend', schedule);
      win.removeEventListener('resize', schedule);
    };
  }, [ref, active]);

  return area;
}

export { useVisibleCanvasArea };
export type { AreaRect };
