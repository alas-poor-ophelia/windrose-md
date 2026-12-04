/**
 * toolbarPosition.ts
 *
 * Shared positioning logic for selection toolbars.
 * Handles flip-above/below detection and horizontal clamping.
 */

interface ToolbarBounds {
  screenX: number;
  screenY: number;
  width: number;
  height: number;
}

interface ToolbarPositionOptions {
  bounds: ToolbarBounds | null;
  containerRef: { current: HTMLElement | null };
  toolbarWidth: number;
  toolbarHeight: number;
  extraHeight?: number;
  /**
   * Never cover the anchor: when neither above nor below fully fits, place
   * the toolbar BESIDE the anchor (vertically clamped) instead of letting it
   * overflow onto it. Opt-in — default keeps the classic flip-only behavior.
   */
  avoidAnchorOverlap?: boolean;
}

interface ToolbarPositionResult {
  toolbarX: number;
  toolbarY: number;
  shouldFlipAbove: boolean;
  selectionTop: number;
  selectionBottom: number;
  viewportOffsetX: number;
  viewportOffsetY: number;
  /**
   * Set for avoidAnchorOverlap above-placements: CSS `bottom` (px from the
   * container's bottom edge) pinning the toolbar's BOTTOM above the anchor.
   * Consumers must style `bottom` instead of `top` when present — the real
   * rendered height can exceed the estimate, and a top-anchored card would
   * bleed down over the anchor; bottom-anchored it grows upward and clips
   * at the container top instead.
   */
  anchorBottom?: number;
  /**
   * Set for avoidAnchorOverlap placements: the most height the toolbar can
   * take on its side without leaving the container. Consumers cap the
   * toolbar to it and scroll the body when the real height is larger.
   */
  maxHeight?: number;
}

function computeToolbarPosition({
  bounds,
  containerRef,
  toolbarWidth,
  toolbarHeight,
  extraHeight = 0,
  avoidAnchorOverlap = false
}: ToolbarPositionOptions): ToolbarPositionResult | null {
  if (!bounds || !containerRef.current) return null;

  const toolbarGap = 8;
  const containerRect = containerRef.current.getBoundingClientRect();
  const containerHeight = containerRect.height;

  const selectionBottom = bounds.screenY + bounds.height / 2;
  const selectionTop = bounds.screenY - bounds.height / 2;

  const totalHeight = toolbarHeight + extraHeight;
  const totalHeightBelow = toolbarGap + totalHeight;
  const spaceBelow = containerHeight - selectionBottom;
  let shouldFlipAbove = spaceBelow < totalHeightBelow + 20;

  let toolbarX = bounds.screenX - toolbarWidth / 2;
  let toolbarY: number;

  if (shouldFlipAbove) {
    toolbarY = selectionTop - toolbarGap - toolbarHeight;
  } else {
    toolbarY = selectionBottom + toolbarGap;
  }

  let anchorBottom: number | undefined;
  let maxHeight: number | undefined;
  if (avoidAnchorOverlap) {
    // Invariant: the toolbar must NEVER cover the anchor. Below placements
    // pin the TOP edge under the anchor; above placements pin the BOTTOM
    // edge over it via `anchorBottom`. Every placement reports `maxHeight`,
    // the room on its side, so a toolbar taller than that scrolls instead
    // of leaving the container. There is deliberately no centered fallback.
    const roomBelow = containerHeight - 4 - (selectionBottom + toolbarGap);
    const roomAbove = selectionTop - toolbarGap - 4;
    const fitsBelow = totalHeight <= roomBelow;
    const fitsAbove = totalHeight <= roomAbove;
    const rightX = bounds.screenX + bounds.width / 2 + toolbarGap;
    const leftX = bounds.screenX - bounds.width / 2 - toolbarGap - toolbarWidth;
    const fitsRight = rightX + toolbarWidth <= containerRect.width - 4;
    const fitsLeft = leftX >= 4;
    if (!fitsBelow && !fitsAbove && (fitsRight || fitsLeft)) {
      // Beside the anchor (right first), vertically clamped — the offset
      // clears the anchor's half-width, so it can never sit on it
      toolbarY = Math.max(4, Math.min(containerHeight - totalHeight - 4, bounds.screenY - totalHeight / 2));
      toolbarX = fitsRight ? rightX : leftX;
      return {
        toolbarX, toolbarY, shouldFlipAbove, selectionTop, selectionBottom,
        viewportOffsetX: containerRect.left,
        viewportOffsetY: containerRect.top,
        maxHeight: Math.max(0, containerHeight - 4 - toolbarY)
      };
    }
    // Below when it fits, else above when it fits, else (nothing fits) the
    // roomier side, capped to it
    if (fitsBelow || (!fitsAbove && roomBelow >= roomAbove)) {
      shouldFlipAbove = false;
      toolbarY = selectionBottom + toolbarGap;
      maxHeight = Math.max(0, roomBelow);
    } else {
      shouldFlipAbove = true;
      toolbarY = selectionTop - toolbarGap - toolbarHeight;
      anchorBottom = containerHeight - (selectionTop - toolbarGap);
      maxHeight = Math.max(0, roomAbove);
    }
  }

  const minX = 4;
  const maxX = containerRect.width - toolbarWidth - 4;
  toolbarX = Math.max(minX, Math.min(maxX, toolbarX));

  return {
    toolbarX, toolbarY, shouldFlipAbove, selectionTop, selectionBottom,
    viewportOffsetX: containerRect.left,
    viewportOffsetY: containerRect.top,
    ...(anchorBottom != null ? { anchorBottom } : {}),
    ...(maxHeight != null ? { maxHeight } : {})
  };
}

export { computeToolbarPosition };