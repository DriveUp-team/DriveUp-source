export type NativeOverlayRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/** Android dispatches gestures before DOM hit testing, so every foreground UI group is excluded. */
export function nativeMapOverlays(
  root: Element | null,
  width: number,
  height: number,
): NativeOverlayRect[] {
  const nodes = root?.querySelectorAll("[data-native-map-overlay]") ?? [];
  const rectangles: NativeOverlayRect[] = [];
  for (const node of nodes) {
    const style = getComputedStyle(node);
    if (
      !node.getClientRects().length ||
      style.display === "none" ||
      style.visibility === "hidden"
    )
      continue;
    const bounds = node.getBoundingClientRect();
    const x = Math.max(0, bounds.left),
      y = Math.max(0, bounds.top);
    const w = Math.min(width, bounds.right) - x,
      h = Math.min(height, bounds.bottom) - y;
    if (w > 0 && h > 0) rectangles.push({ x, y, width: w, height: h });
  }
  // Native accepts eight groups. If a future screen exceeds it, keep UI touchable.
  return rectangles.length <= 8 ? rectangles : [{ x: 0, y: 0, width, height }];
}
