/**
 * AnchoredPopup.tsx
 *
 * Shared shell for the small transient popups anchored to a container-relative
 * point (TerrainPickerPopup, LevelPickerPopup): the selection-card chrome,
 * placement, click-outside and Escape dismissal, and an edge clamp. Popups
 * supply only a title and body as children.
 *
 * Listeners go on the popup's own ownerDocument and the timer on that
 * document's window, so the popup works in pop-out windows.
 */

import type { ComponentChildren, VNode } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';

import { CornerBrackets } from '../shared/CornerBrackets';
import { popoverOpensAbove } from '../shared/popoverClamp';
import { Z_INDEX } from '../../core/dmtConstants';
import { useVisibleCanvasArea } from '../../hooks/canvas/useVisibleCanvasArea';

interface AnchoredPopupProps {
  /** Anchor position, container-relative: opens below `y`. */
  x: number;
  y: number;
  /** Top of the anchor (container-relative), for flipping above it when the
   *  container lacks room below; defaults to `y` (a point anchor). */
  anchorTop?: number;
  /** Root class names after the shared `windrose-selection-card`. */
  className: string;
  /** Unique SVG filter id for the corner brackets. */
  filterId: string;
  onClose: () => void;
  /** True when the CSS centres the popup on x (translateX(-50%)); the clamp then keeps both halves inside. */
  centered?: boolean;
  /** Dialog semantics: role="dialog" with this label. */
  ariaLabel?: string;
  /** Move focus to the first button when the popup opens. */
  focusFirst?: boolean;
  /** Clamp into the visible map area (clear of the edge rail and the tile
   *  drawer, useVisibleCanvasArea) instead of the whole container. */
  clampToVisibleArea?: boolean;
  children: ComponentChildren;
}

const EDGE_MARGIN = 4;
/** Gap between the anchor and the popup, above or below it. */
const ANCHOR_GAP = 10;

const AnchoredPopup = ({
  x,
  y: anchorY,
  anchorTop,
  className,
  filterId,
  onClose,
  centered = false,
  ariaLabel,
  focusFirst = false,
  clampToVisibleArea = false,
  children
}: AnchoredPopupProps): VNode => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const visibleArea = useVisibleCanvasArea(rootRef, clampToVisibleArea);

  useEffect(() => {
    const root = rootRef.current;
    const doc = root?.ownerDocument ?? activeDocument;
    const win = doc.defaultView ?? activeWindow;
    const onPointerDown = (e: PointerEvent): void => {
      const target = e.targetNode;
      if (rootRef.current != null && target != null && !rootRef.current.contains(target)) {
        onClose();
      }
    };
    // Escape closes the popup and must not also reach the map's own key
    // handling (which would clear the selection).
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      onClose();
    };
    // Deferred so the opening click does not immediately dismiss.
    const id = win.setTimeout(() => doc.addEventListener('pointerdown', onPointerDown, true), 0);
    doc.addEventListener('keydown', onKeyDown, true);
    return () => {
      win.clearTimeout(id);
      doc.removeEventListener('pointerdown', onPointerDown, true);
      doc.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onClose]);

  useEffect(() => {
    if (focusFirst) rootRef.current?.querySelector('button')?.focus({ preventScroll: true });
  }, [focusFirst]);

  // Keep the box inside the container: measured, so it adapts to the content
  // size. Horizontally it slides; vertically it opens below the anchor and
  // flips above it when only the space above fits (popoverOpensAbove, shared
  // with the colour and icon pickers). When neither side fits, the body is
  // capped to the container height and scrolls inside the chrome.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const parent = root?.parentElement;
    // The box the popup stays in, in the parent's coordinates; the math
    // below works relative to its top-left corner
    const bounds = visibleArea ?? { left: 0, top: 0, right: parent?.clientWidth ?? 0, bottom: parent?.clientHeight ?? 0 };
    const parentWidth = bounds.right - bounds.left;
    if (root == null || parentWidth <= 0 || root.offsetWidth === 0) return;
    const half = centered ? root.offsetWidth / 2 : 0;
    const max = Math.max(half + EDGE_MARGIN, parentWidth - root.offsetWidth + half - EDGE_MARGIN);
    root.style.left = `${bounds.left + Math.min(Math.max(x - bounds.left, half + EDGE_MARGIN), max)}px`;

    const parentHeight = bounds.bottom - bounds.top;
    if (parentHeight <= 0) return;
    const content = root.querySelector<HTMLElement>('.windrose-selection-card-content');
    root.classList.remove('is-capped');
    content?.style.removeProperty('max-height');
    const y = anchorY - bounds.top;
    const top = (anchorTop ?? anchorY) - bounds.top;
    const above = popoverOpensAbove(false, top, y, root.offsetHeight, ANCHOR_GAP, parentHeight);
    const room = above ? top - ANCHOR_GAP : parentHeight - y - ANCHOR_GAP;
    const fits = root.offsetHeight <= room;
    if (!fits && content != null) {
      // Neither side fits: cap the body to the container and scroll inside it.
      const chrome = root.offsetHeight - content.offsetHeight;
      content.style.maxHeight = `${Math.max(0, parentHeight - 2 * EDGE_MARGIN - chrome)}px`;
      root.classList.add('is-capped');
    }
    const height = root.offsetHeight;
    const wanted = above ? top - ANCHOR_GAP - height : y + ANCHOR_GAP;
    const maxTop = Math.max(EDGE_MARGIN, parentHeight - height - EDGE_MARGIN);
    root.style.top = `${bounds.top + (fits ? wanted : Math.min(Math.max(wanted, EDGE_MARGIN), maxTop))}px`;
  }, [x, anchorY, anchorTop, centered, visibleArea]);

  return (
    <div
      ref={rootRef}
      className={`windrose-selection-card ${className}`}
      role={ariaLabel !== undefined ? 'dialog' : undefined}
      aria-label={ariaLabel}
      style={{
        left: `${x}px`,
        top: `${anchorY + ANCHOR_GAP}px`,
        zIndex: Z_INDEX.DRAWING_LAYER + 2
      }}
    >
      <CornerBrackets classPrefix="windrose-selection-card-bracket" variant="minimal" filterId={filterId} />
      <div className="windrose-selection-card-content">{children}</div>
    </div>
  );
};

export { AnchoredPopup };
export type { AnchoredPopupProps };
