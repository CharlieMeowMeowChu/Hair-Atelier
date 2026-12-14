export const dragActivationDistancePx = 6;

export function curlDirectionFromDrag(startX: number, endX: number): 1 | -1 | undefined {
  const horizontalDistance = endX - startX;
  if (!Number.isFinite(horizontalDistance) || Math.abs(horizontalDistance) < dragActivationDistancePx) return undefined;
  return horizontalDistance > 0 ? 1 : -1;
}

export function hasExceededDragThreshold(
  start: Readonly<{ x: number; y: number }>,
  current: Readonly<{ x: number; y: number }>,
): boolean {
  return Math.hypot(current.x - start.x, current.y - start.y) >= dragActivationDistancePx;
}
