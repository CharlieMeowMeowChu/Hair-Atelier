import type { ScreenBounds, ScreenPoint } from './sweep-sampling';

export interface VisiblePixel {
  readonly id: number;
  readonly column: number;
  /** Row in the WebGL bottom-up buffer. */
  readonly row: number;
  readonly x: number;
  readonly y: number;
}

/**
 * Find the closest opaque nonzero 24-bit ID in an RGBA8 visibility snapshot.
 * The snapshot must have already resolved hair/head depth, with blending,
 * antialiasing and colour transforms disabled; zero is reserved for empty or
 * opaque occluders. Pixel centres are returned in the canvas's CSS coordinates.
 */
export function nearestVisiblePixel(rgba: Uint8Array, width: number, height: number, bounds: ScreenBounds, point: ScreenPoint, radius: number): VisiblePixel | undefined {
  const { left, right, top, bottom } = bounds;
  const { x, y } = point;
  if (![left, right, top, bottom, x, y, radius].every(Number.isFinite) || left >= right || top >= bottom || radius < 0 ||
      x < left || x > right || y < top || y > bottom || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width <= 0 || height <= 0 || !Number.isSafeInteger(width * height * 4) || rgba.length !== width * height * 4 ||
      !Number.isFinite(radius * radius)) return;
  const sx = width / (right - left), sy = height / (bottom - top);
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || sx <= 0 || sy <= 0) return;
  const minX = Math.max(0, Math.ceil((x - radius - left) * sx - .5));
  const maxX = Math.min(width - 1, Math.floor((x + radius - left) * sx - .5));
  const minY = Math.max(0, Math.ceil((bottom - y - radius) * sy - .5));
  const maxY = Math.min(height - 1, Math.floor((bottom - y + radius) * sy - .5));
  let nearest = radius * radius, result: VisiblePixel | undefined;
  for (let row = minY; row <= maxY; row += 1) {
    const pixelY = bottom - (row + .5) / sy;
    for (let column = minX; column <= maxX; column += 1) {
      const i = (row * width + column) * 4;
      const id = rgba[i] | (rgba[i + 1] << 8) | (rgba[i + 2] << 16);
      if (!id || rgba[i + 3] !== 255) continue;
      const pixelX = left + (column + .5) / sx;
      const distance = (pixelX - x) ** 2 + (pixelY - y) ** 2;
      if (distance <= nearest && (!result || distance < nearest)) {
        nearest = distance;
        result = { id, column, row, x: pixelX, y: pixelY };
      }
    }
  }
  return result;
}
