import type { Vec3 } from './hair-core';

const epsilon = 1e-10;
const skipLimit = epsilon * (1 - 1e-12);
const blockSize = 32;

/**
 * Find precisely the same nearest non-coincident point as a linear scan.
 * Long nearly coincident runs are skipped only when a bounding box or an
 * enclosing sphere proves every point in a block is within the tolerance.
 * Ambiguous bounds, including non-finite inputs, use individual comparisons.
 */
export function ribbonTangentLookup(points: readonly Vec3[]): (index: number) => Vec3 {
  let bounds: Float64Array[] | undefined;
  let base = 0;
  const center = (node: number, axis: number): number => (bounds![axis][node] + bounds![axis + 3][node]) / 2;
  const distance = (point: Vec3, node: number): number => Math.hypot(point[0] - center(node, 0), point[1] - center(node, 1), point[2] - center(node, 2));

  const buildBounds = (): void => {
    const blocks = Math.ceil(points.length / blockSize);
    base = 1;
    while (base < blocks) base *= 2;
    bounds = Array.from({ length: 7 }, (_, axis) => {
      const values = new Float64Array(base * 2);
      values.fill(axis < 3 ? Infinity : axis < 6 ? -Infinity : 0);
      return values;
    });
    for (let i = 0; i < points.length; i += 1) {
      const node = base + Math.floor(i / blockSize);
      for (let axis = 0; axis < 3; axis += 1) {
        const value = points[i][axis];
        if (!Number.isFinite(value)) {
          bounds[axis][node] = -Infinity;
          bounds[axis + 3][node] = Infinity;
        } else {
          bounds[axis][node] = Math.min(bounds[axis][node], value);
          bounds[axis + 3][node] = Math.max(bounds[axis + 3][node], value);
        }
      }
    }
    for (let node = base - 1; node >= 1; node -= 1) {
      for (let axis = 0; axis < 3; axis += 1) {
        bounds[axis][node] = Math.min(bounds[axis][node * 2], bounds[axis][node * 2 + 1]);
        bounds[axis + 3][node] = Math.max(bounds[axis + 3][node * 2], bounds[axis + 3][node * 2 + 1]);
      }
    }
    // Non-finite/overflowing bounds create NaN/Infinity radii; neither can
    // satisfy the strict skip comparison, so those nodes use linear fallback.
    for (let i = 0; i < points.length; i += 1) {
      const node = base + Math.floor(i / blockSize), point = points[i];
      bounds[6][node] = Math.max(bounds[6][node], distance(point, node));
    }
    for (let node = base - 1; node >= 1; node -= 1) {
      for (let child = node * 2; child <= node * 2 + 1; child += 1) {
        const d = distance([center(child, 0), center(child, 1), center(child, 2)], node);
        bounds[6][node] = Math.max(bounds[6][node], d + bounds[6][child]);
      }
    }

  };

  const direction = (index: number, other: number, previous: boolean): Vec3 => {
    const a = points[previous ? index : other], b = points[previous ? other : index];
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  };
  const distinct = (index: number, other: number, previous: boolean): Vec3 | undefined => {
    const delta = direction(index, other, previous);
    const length = Math.hypot(...delta);
    if (!(length > epsilon)) return undefined;
    // The guarded length is the same Math.hypot of these three components.
    const inverse = 1 / length;
    return delta.map((value) => value * inverse) as unknown as Vec3;
  };

  const find = (index: number, from: number, to: number, previous: boolean): Vec3 | undefined => {
    if (from > to) return undefined;
    if (!bounds) buildBounds();
    const box = bounds!;
    const search = (node: number, firstBlock: number, lastBlock: number): Vec3 | undefined => {
      const first = firstBlock * blockSize, last = Math.min(points.length - 1, (lastBlock + 1) * blockSize - 1);
      if (last < from || first > to) return undefined;
      const p = points[index];
      const x = Math.max(Math.abs(p[0] - box[0][node]), Math.abs(p[0] - box[3][node]));
      const y = Math.max(Math.abs(p[1] - box[1][node]), Math.abs(p[1] - box[4][node]));
      const z = Math.max(Math.abs(p[2] - box[2][node]), Math.abs(p[2] - box[5][node]));
      if (Math.hypot(x, y, z) < skipLimit || distance(p, node) + box[6][node] < skipLimit) return undefined;
      if (firstBlock === lastBlock) {
        const low = Math.max(first, from), high = Math.min(last, to);
        for (let i = previous ? high : low; previous ? i >= low : i <= high; i += previous ? -1 : 1) {
          const result = distinct(index, i, previous);
          if (result) return result;
        }
        return undefined;
      }
      const mid = Math.floor((firstBlock + lastBlock) / 2);
      return previous
        ? search(node * 2 + 1, mid + 1, lastBlock) ?? search(node * 2, firstBlock, mid)
        : search(node * 2, firstBlock, mid) ?? search(node * 2 + 1, mid + 1, lastBlock);
    };
    return search(1, 0, base - 1);
  };

  return (index: number): Vec3 => {
    // Most points are immediately distinct, so avoid building an index in the
    // normal case and preserve the original incoming-before-outgoing rule.
    for (let i = index - 1; i >= Math.max(0, index - blockSize); i -= 1) {
      const result = distinct(index, i, true);
      if (result) return result;
    }
    const earlier = find(index, 0, index - blockSize - 1, true);
    if (earlier) return earlier;
    for (let i = index + 1; i <= Math.min(points.length - 1, index + blockSize); i += 1) {
      const result = distinct(index, i, false);
      if (result) return result;
    }
    return find(index, index + blockSize + 1, points.length - 1, false) ?? [0, -1, 0];
  };
}
