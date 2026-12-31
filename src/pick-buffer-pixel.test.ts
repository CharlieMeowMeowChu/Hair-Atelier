import { describe, expect, it } from 'vitest';
import { nearestVisiblePixel } from './pick-buffer-pixel';

function pixels(width: number, height: number) {
  const rgba = new Uint8Array(width * height * 4);
  const set = (x: number, y: number, id: number, alpha = 255) => {
    const i = (y * width + x) * 4;
    rgba[i] = id & 255; rgba[i + 1] = (id >>> 8) & 255; rgba[i + 2] = (id >>> 16) & 255; rgba[i + 3] = alpha;
  };
  return { rgba, set };
}

describe('visible picking pixels', () => {
  it('returns the nearest non-background opaque pixel in bottom-up WebGL data', () => {
    const { rgba, set } = pixels(5, 5);
    set(3, 2, 0x030201); set(2, 4, 17); set(2, 2, 0); set(1, 2, 21, 128);
    const result = nearestVisiblePixel(rgba, 5, 5, { left: 10, top: 20, right: 110, bottom: 120 }, { x: 60, y: 70 }, 30);
    expect(result).toEqual({ id: 0x030201, column: 3, row: 2, x: 80, y: 70 });
  });

  it('uses CSS distance with non-uniform pixel scaling and clips to the circular radius', () => {
    const { rgba, set } = pixels(10, 10);
    set(6, 5, 1); set(5, 6, 2); set(8, 8, 3);
    const bounds = { left: 0, top: 0, right: 200, bottom: 100 };
    expect(nearestVisiblePixel(rgba, 10, 10, bounds, { x: 110, y: 45 }, 20)?.id).toBe(2);
    expect(nearestVisiblePixel(rgba, 10, 10, bounds, { x: 110, y: 45 }, 5)).toBeUndefined();
  });

  it('supports edge pixels and deterministic ties without wrapping rows', () => {
    const { rgba, set } = pixels(4, 4);
    set(0, 0, 1); set(1, 0, 2); set(0, 3, 3);
    const bounds = { left: 5, top: 7, right: 45, bottom: 47 };
    expect(nearestVisiblePixel(rgba, 4, 4, bounds, { x: 15, y: 42 }, 6)?.id).toBe(1);
    expect(nearestVisiblePixel(rgba, 4, 4, bounds, { x: 5, y: 47 }, 8)?.id).toBe(1);
    expect(nearestVisiblePixel(rgba, 4, 4, bounds, { x: 4, y: 47 }, 20)).toBeUndefined();
  });

  it('fails closed on invalid dimensions, data, coordinates and radius', () => {
    const bounds = { left: 0, top: 0, right: 10, bottom: 10 }, rgba = new Uint8Array(4);
    for (const result of [
      nearestVisiblePixel(rgba, 2, 2, bounds, { x: 1, y: 1 }, 2),
      nearestVisiblePixel(rgba, 1, 1, bounds, { x: NaN, y: 1 }, 2),
      nearestVisiblePixel(rgba, 1, 1, bounds, { x: 1, y: 1 }, Infinity),
      nearestVisiblePixel(rgba, 1, 1, bounds, { x: 1, y: 1 }, -1),
      nearestVisiblePixel(rgba, 1, 1, { ...bounds, right: 0 }, { x: 1, y: 1 }, 2),
    ]) expect(result).toBeUndefined();
  });

  it('agrees with an exhaustive search across varied viewport ratios and boundaries', () => {
    let seed = 0x12345678;
    const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 2 ** 32; };
    for (let iteration = 0; iteration < 150; iteration += 1) {
      const width = 1 + Math.floor(random() * 19), height = 1 + Math.floor(random() * 13);
      const bounds = { left: -12, top: 7, right: 1 + random() * 300, bottom: 8 + random() * 200 };
      const point = { x: bounds.left + random() * (bounds.right - bounds.left), y: bounds.top + random() * (bounds.bottom - bounds.top) };
      const radius = random() * 65, { rgba, set } = pixels(width, height);
      for (let row = 0; row < height; row += 1) for (let column = 0; column < width; column += 1) {
        if (random() < .2) set(column, row, 1 + row * width + column);
      }
      let expected: { id: number; column: number; row: number; x: number; y: number } | undefined;
      let best = radius ** 2;
      for (let row = 0; row < height; row += 1) for (let column = 0; column < width; column += 1) {
        const offset = (row * width + column) * 4;
        const id = rgba[offset] | rgba[offset + 1] << 8 | rgba[offset + 2] << 16;
        if (!id || rgba[offset + 3] !== 255) continue;
        const x = bounds.left + (column + .5) * (bounds.right - bounds.left) / width;
        const y = bounds.bottom - (row + .5) * (bounds.bottom - bounds.top) / height;
        const d = (x - point.x) ** 2 + (y - point.y) ** 2;
        if (d <= best && (!expected || d < best)) { best = d; expected = { id, column, row, x, y }; }
      }
      const actual = nearestVisiblePixel(rgba, width, height, bounds, point, radius);
      expect(actual && [actual.id, actual.column, actual.row]).toEqual(expected && [expected.id, expected.column, expected.row]);
    }
  });
});
