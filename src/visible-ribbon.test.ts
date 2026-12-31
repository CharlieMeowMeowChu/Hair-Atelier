import { describe, expect, it } from 'vitest';
import { Line3, Triangle, Vector3 } from 'three';
import { createDemoHairState, HairEditor } from './hair-core';
import { fullHairSamples } from './visible-hair';
import { buildVisibleRibbon } from './visible-ribbon';
import { buildRibbonGeometryData, type RibbonGeometryData } from './ribbon-geometry';

const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };
function triangles(geometry: RibbonGeometryData): Triangle[] {
  const point = (index: number) => new Vector3().fromArray(geometry.positions, index * 3);
  const result: Triangle[] = [];
  for (let i = 0; i < geometry.indices.length; i += 3) result.push(new Triangle(point(geometry.indices[i]), point(geometry.indices[i + 1]), point(geometry.indices[i + 2])));
  return result;
}
function maxSurfaceDistance(source: RibbonGeometryData, target: RibbonGeometryData): number {
  const targetTriangles = triangles(target);
  const nearest = new Vector3();
  let max = 0;
  for (let i = 0; i < source.positions.length; i += 3) {
    const point = new Vector3().fromArray(source.positions, i);
    max = Math.max(max, Math.min(...targetTriangles.map((triangle) => triangle.closestPointToPoint(point, nearest).distanceTo(point))));
  }
  return max;
}
describe('visible ribbon clipping', () => {
  it('preserves material coordinates for every displayed vertex, including an interpolated cut edge', () => {
    const samples = [
      { s: 0, point: [0.3, 0, 0] as const },
      { s: 0.1, point: [0.3, 0.1, 0] as const },
      { s: 0.2, point: [0.3, 0.2, 0] as const },
    ];
    // The guide's y coordinate is exactly its material coordinate, so this
    // checks the independent relationship even for newly clipped vertices.
    const ordinary = buildVisibleRibbon(samples, 0.15, 0.006, head);
    expect(ordinary).not.toHaveProperty('materialS');
    for (const cut of [0.05, 0.1, 0.15, 0.2]) {
      const geometry = buildVisibleRibbon(samples, cut, 0.006, head, true);
      const regular = buildVisibleRibbon(samples, cut, 0.006, head);
      expect(geometry.positions).toEqual(regular.positions);
      expect(geometry.indices).toEqual(regular.indices);
      expect(geometry.materialS).toBeInstanceOf(Float64Array);
      expect(geometry.materialS.length).toBe(geometry.positions.length / 3);
      expect([...geometry.materialS]).toContain(cut);
      expect(geometry.indices.length).toBeGreaterThan(0);
      for (let i = 0; i < geometry.materialS.length; i += 1) {
        expect(geometry.materialS[i]).toBeCloseTo(geometry.positions[3 * i + 1], 6);
        expect(geometry.materialS[i]).toBeGreaterThanOrEqual(0);
        expect(geometry.materialS[i]).toBeLessThanOrEqual(cut);
      }
    }
    const empty = buildVisibleRibbon(samples, 0, 0.006, head, true);
    expect(empty.indices.length).toBe(0);
    expect(empty.materialS.length).toBe(empty.positions.length / 3);
  });

  it('assigns the original sample coordinate to extra vertices on a narrower outgoing seam', () => {
    const collider = { center: [0, 0, 0] as const, radii: [1, 1, 1] as const, clearance: 0.018 };
    const samples = [
      { s: 0, point: [1, 0, 0] as const },
      { s: 0.01, point: [1.02, 0, 0.01] as const },
      { s: 0.02, point: [1.000001, 0, 0.02] as const },
    ];
    const full = buildRibbonGeometryData(samples.map(({ point }) => point), 0.006, collider, samples.map(({ s }) => s));
    expect(full.sampleIndices).toBeDefined();
    const seam = samples.length * 2;
    expect(full.indices).toContain(seam);
    expect(full.indices).toContain(seam + 1);
    const geometry = buildVisibleRibbon(samples, 0.02, 0.006, collider, true);
    expect(geometry.materialS.length).toBe(geometry.positions.length / 3);
    for (const original of [seam, seam + 1]) {
      const p = Array.from(full.positions.slice(original * 3, original * 3 + 3));
      const matching: number[] = [];
      for (let i = 0; i < geometry.materialS.length; i += 1) {
        if (p.every((value, axis) => value === geometry.positions[i * 3 + axis])) matching.push(i);
      }
      expect(matching.length).toBeGreaterThan(0);
      for (const i of matching) expect(geometry.materialS[i]).toBe(samples[full.sampleIndices![original]].s);
    }
  });

  it('keeps the full-tail tangent when all points stay close to the root', () => {
    const q = 0.9e-10, a = q / Math.sqrt(2);
    const samples = [
      { s: 0, point: [0.3, 0, 0] as const },
      { s: 0.001, point: [0.3 + q, 0, 0] as const },
      { s: 0.002, point: [0.3 + q, 0, 0] as const },
      { s: 0.003, point: [0.3 + q, 0, 0] as const },
      { s: 0.004, point: [0.3 - a, 0, a] as const },
    ];
    // The duplicate material coordinate forces the complete path. This root
    // is well outside the head, so disabling the scalp fan has no effect.
    const fullPath = [...samples, samples[samples.length - 1]];
    for (const cut of [0.0005, 0.001, 0.0015]) {
      const expected = buildVisibleRibbon(fullPath, cut, 0.006, head);
      expect(expected.indices.length).toBeGreaterThan(0);
      expect(buildVisibleRibbon(samples, cut, 0.006, head)).toEqual(expected);
    }
  });

  it('keeps the full-tail tangent for a near-root point even after the root has a distinct point', () => {
    const e = 1e-10, root = 0.3;
    const samples = [
      { s: 0, point: [root, 0, 0] as const },
      { s: 0.001, point: [root + 0.9 * e, 0, 0] as const },
      { s: 0.002, point: [root + 1.1 * e, 0, 0] as const },
      { s: 0.003, point: [root + 0.2 * e, 0, 0] as const },
      { s: 0.004, point: [root + 0.2 * e, 0, 0] as const },
      { s: 0.005, point: [root - 0.8 * e, 0, 0.6 * e] as const },
    ];
    const expected = buildVisibleRibbon([...samples, samples[samples.length - 1]], 0.0025, 0.006, head);
    expect(expected.indices.length).toBeGreaterThan(0);
    expect(buildVisibleRibbon(samples, 0.0025, 0.006, head)).toEqual(expected);
  });

  it('preserves the existing clipped surface when a later sample has a duplicate arc coordinate', () => {
    const source = createDemoHairState().strands[0];
    const normalized = Math.hypot(...source.root.map((value, axis) => value / head.radii[axis]));
    const root: [number, number, number] = [source.root[0] / normalized, source.root[1] / normalized, source.root[2] / normalized];
    const samples = fullHairSamples({ ...source, root }, head);
    const last = samples.at(-1)!;
    // Existing behavior disables the material-coordinate taper for a full
    // sequence with duplicate coordinates. An optimization must not silently
    // re-enable it just because the duplicate lies beyond the cut.
    const geometry = buildVisibleRibbon([...samples, { s: last.s, point: last.point }], 0.02, 0.006, head);
    const surface = triangles(geometry), target = new Vector3(...root), nearest = new Vector3();
    expect(surface.length).toBeGreaterThan(0);
    expect(Math.min(...surface.map((triangle) => triangle.closestPointToPoint(target, nearest).distanceTo(target)))).toBeGreaterThan(0.001);
  });

  it('keeps the clipped scalp-root surface unchanged when the recorded tail grows much longer', () => {
    const base = createDemoHairState(), source = base.strands[0];
    const normalized = Math.hypot(...source.root.map((value, axis) => value / head.radii[axis]));
    const root: [number, number, number] = [source.root[0] / normalized, source.root[1] / normalized, source.root[2] / normalized];
    const editor = new HairEditor({ ...base, strands: [{ ...source, root, maximumLength: source.length }] });
    expect(editor.curlRange(source.id, { startS: 0.0067, endS: source.length, radius: 0.005, pitch: 0.005, phase: 0.3, direction: 1 }).changed).toBe(true);
    const clip = (length: number) => buildVisibleRibbon(fullHairSamples(editor.exportState().strands[0], head), length, 0.006, head);
    const cuts = [0.0023, 0.005, 0.0067, 0.12373];
    const before = cuts.map(clip);
    expect(editor.growBy(source.id, 0.5).changed).toBe(true);
    cuts.forEach((cut, index) => expect(clip(cut)).toEqual(before[index]));
  });

  it('connects scalp-surface roots to a nondegenerate ribbon without entering the head', () => {
    for (const source of createDemoHairState().strands) {
      const normalized = Math.hypot(...source.root.map((value, axis) => value / head.radii[axis]));
      for (const radialScale of [1, 1 + 1e-7]) {
        const root = source.root.map((value) => value / normalized * radialScale) as [number, number, number];
        const strand = { ...source, root };
        const samples = fullHairSamples(strand, head);
        const geometry = buildVisibleRibbon(samples, 0.02, 0.006, head);
        const surface = triangles(geometry);
        expect(surface.length).toBeGreaterThan(0);
        const target = new Vector3(...root);
        const nearest = new Vector3();
        expect(Math.min(...surface.map((triangle) => triangle.closestPointToPoint(target, nearest).distanceTo(target)))).toBeLessThan(0.000001);
        for (const triangle of surface) {
          const scaled = new Triangle(...([triangle.a, triangle.b, triangle.c].map((point) => new Vector3(
            point.x / head.radii[0], point.y / head.radii[1], point.z / head.radii[2],
          )) as [Vector3, Vector3, Vector3]));
          const distance = scaled.closestPointToPoint(new Vector3(), new Vector3()).length();
          expect(Number.isFinite(distance) && distance >= 1 - 1e-6).toBe(true);
        }
      }
    }
  });

  it('preserves the scalp-root prefix when curling begins inside either of the first two grid cells', () => {
    for (const source of createDemoHairState().strands) {
      const normalized = Math.hypot(...source.root.map((value, axis) => value / head.radii[axis]));
      const root = source.root.map((value) => value / normalized) as [number, number, number];
      for (const [start, radius, pitch] of [
        [0.0023, 0.025, 0.08], [0.0067, 0.025, 0.08], [0.0103, 0.025, 0.08],
        [0.0023, 0.005, 0.005], [0.0067, 0.005, 0.005], [0.0103, 0.005, 0.005],
      ]) {
        for (const direction of [-1, 1] as const) {
          const state = { ...createDemoHairState(), strands: [{ ...source, root }] };
          const editor = new HairEditor(state);
          const strand = () => editor.exportState().strands[0];
          const before = buildVisibleRibbon(fullHairSamples(strand(), head), start, 0.006, head);
          expect(editor.curlRange(source.id, { startS: start, endS: start + 0.05, radius, pitch, phase: 0.3, direction }).changed).toBe(true);
          const after = buildVisibleRibbon(fullHairSamples(strand(), head), start, 0.006, head);
          expect(before.indices.length).toBeGreaterThan(0);
          expect(after.indices.length).toBeGreaterThan(0);
          expect(maxSurfaceDistance(before, after), `${source.id} ${start} ${radius} ${direction} before`).toBeLessThanOrEqual(0.0005);
          expect(maxSurfaceDistance(after, before), `${source.id} ${start} ${radius} ${direction} after`).toBeLessThanOrEqual(0.0005);
        }
      }
    }
  });

  it('keeps the root surface stable when a root moves by a tiny amount', () => {
    const source = createDemoHairState().strands[0];
    const normalized = Math.hypot(...source.root.map((value, axis) => value / head.radii[axis]));
    const render = (scale: number) => {
      const root = source.root.map((value) => value / normalized * scale) as [number, number, number];
      const strand = { ...source, root };
      return buildVisibleRibbon(fullHairSamples(strand, head), 0.02, 0.006, head);
    };
    const a = render(1 + 0.999e-6), b = render(1 + 1.001e-6);
    expect(maxSurfaceDistance(a, b)).toBeLessThanOrEqual(0.0005);
    expect(maxSurfaceDistance(b, a)).toBeLessThanOrEqual(0.0005);
  });

  it('does not make the root fan pop in when the first segment moves slightly', () => {
    const collider = { center: [0, 0, 0] as const, radii: [1, 1, 1] as const, clearance: 0.018 };
    let low = 0, high = 0.003;
    for (let i = 0; i < 50; i += 1) {
      const value = (low + high) / 2;
      if (value > 0.0015 * 0.005 / Math.hypot(value, 0.005) + 1e-7) high = value;
      else low = value;
    }
    const render = (offset: number) => buildVisibleRibbon([
      { s: 0, point: [1, 0, 0] },
      { s: 0.005, point: [1 + offset, 0, 0.005] },
      { s: 0.01, point: [1.02, 0, 0.01] },
    ], 0.005, 0.006, collider);
    const a = render(low - 1e-9), b = render(high + 1e-9);
    expect(a.indices.length).toBeGreaterThan(0);
    expect(b.indices.length).toBeGreaterThan(0);
    expect(maxSurfaceDistance(a, b)).toBeLessThanOrEqual(0.0005);
    expect(maxSurfaceDistance(b, a)).toBeLessThanOrEqual(0.0005);
  });

  it('does not make a tangent-aligned root fan pop in at a tiny clearance change', () => {
    const collider = { center: [0, 0, 0] as const, radii: [1, 1, 1] as const, clearance: 0.018 };
    const render = (offset: number) => buildVisibleRibbon([
      { s: 0, point: [1, 0, 0] },
      { s: 0.005, point: [1 + offset, 0.005, 0] },
      { s: 0.01, point: [1.02, 0.01, 0] },
    ], 0.005, 0.006, collider);
    const a = render(1e-7 - 1e-10), b = render(1e-7 + 1e-10);
    expect(a.indices.length).toBeGreaterThan(0);
    expect(b.indices.length).toBeGreaterThan(0);
    expect(maxSurfaceDistance(a, b)).toBeLessThanOrEqual(0.0005);
    expect(maxSurfaceDistance(b, a)).toBeLessThanOrEqual(0.0005);
  });

  it('narrows a root fan when its full cross-section could enter the head', () => {
    const collider = { center: [0, 0, 0] as const, radii: [1, 1, 1] as const, clearance: 0.018 };
    const samples = [
      { s: 0, point: [1, 0, 0] as const },
      { s: 0.01, point: [1.0001, 0, 0.01] as const },
      { s: 0.02, point: [1.0004, 0, 0.02] as const },
    ];
    const surface = triangles(buildVisibleRibbon(samples, 0.02, 0.006, collider));
    expect(surface.length).toBeGreaterThan(0);
    for (const triangle of surface) {
      expect(triangle.closestPointToPoint(new Vector3(), new Vector3()).length()).toBeGreaterThanOrEqual(1 - 1e-6);
    }
    const full = buildRibbonGeometryData(samples.map(({ point }) => point), 0.006, collider, samples.map(({ s }) => s));
    const left = new Vector3().fromArray(full.positions, 6), right = new Vector3().fromArray(full.positions, 9);
    expect(left.distanceTo(right) / 2).toBeLessThan(0.0002);
    const root = new Vector3(1, 0, 0), nearest = new Vector3();
    expect(Math.min(...surface.map((triangle) => triangle.closestPointToPoint(root, nearest).distanceTo(root)))).toBeLessThan(0.000001);
  });

  it('keeps the root fan surface when the next segment needs a narrower seam', () => {
    const collider = { center: [0, 0, 0] as const, radii: [1, 1, 1] as const, clearance: 0.018 };
    const root = { s: 0, point: [1, 0, 0] as const };
    const next = { s: 0.01, point: [1.02, 0, 0.01] as const };
    const wide = [root, next, { s: 0.02, point: [1.03, 0.01, 0.02] as const }];
    const narrow = [root, next, { s: 0.02, point: [1.000001, 0, 0.02] as const }];
    const full = buildRibbonGeometryData(narrow.map(({ point }) => point), 0.006, collider, narrow.map(({ s }) => s));
    expect(full.sampleIndices).toBeDefined();
    const before = buildVisibleRibbon(wide, 0.01, 0.006, collider);
    const after = buildVisibleRibbon(narrow, 0.01, 0.006, collider);
    expect(before.indices.length).toBeGreaterThan(0);
    expect(after.indices.length).toBeGreaterThan(0);
    expect(maxSurfaceDistance(before, after)).toBeLessThan(0.0000002);
    expect(maxSurfaceDistance(after, before)).toBeLessThan(0.0000002);
    for (const triangle of triangles(after)) {
      expect(triangle.closestPointToPoint(new Vector3(), new Vector3()).length()).toBeGreaterThanOrEqual(1 - 1e-6);
    }
  });

  it('keeps varied scalp-root curls outside the head and preserves the clipped surface', () => {
    for (const source of createDemoHairState().strands) {
      const distance = Math.hypot(...source.root.map((value, axis) => value / head.radii[axis]));
      const root = source.root.map((value) => value / distance) as [number, number, number];
      for (const start of [0.0023, 0.0067, 0.04, 0.12, 0.2]) {
        for (const [radius, pitch] of [[0.025, 0.08], [0.005, 0.005]]) {
          for (const direction of [-1, 1] as const) {
            const editor = new HairEditor({ ...createDemoHairState(), strands: [{ ...source, root }] });
            expect(editor.curlRange(source.id, { startS: start, endS: start + 0.05, radius, pitch, phase: 0.3, direction }).changed).toBe(true);
            const strand = () => editor.exportState().strands[0];
            const full = () => fullHairSamples(strand(), head);
            const originalRoot = strand().root;
            const cut = 0.12373;
            const before = buildVisibleRibbon(full(), cut, 0.006, head);
            const complete = triangles(buildVisibleRibbon(full(), strand().length, 0.006, head));
            expect(complete.length).toBeGreaterThan(0);
            for (const triangle of complete) {
              const scaled = new Triangle(...([triangle.a, triangle.b, triangle.c].map((point) => new Vector3(
                point.x / head.radii[0], point.y / head.radii[1], point.z / head.radii[2],
              )) as [Vector3, Vector3, Vector3]));
              const norm = scaled.closestPointToPoint(new Vector3(), new Vector3()).length();
              expect(Number.isFinite(norm) && norm >= 1 - 1e-6).toBe(true);
            }
            expect(editor.cutAt(source.id, cut).changed).toBe(true);
            expect(buildVisibleRibbon(full(), cut, 0.006, head)).toEqual(before);
            expect(editor.growBy(source.id, 0.05).changed).toBe(true);
            expect(buildVisibleRibbon(full(), cut, 0.006, head)).toEqual(before);
            expect(strand().root).toEqual(originalRoot);
          }
        }
      }
    }
  });
  it('omits collapsed triangles when a guide root lies exactly on the head surface', () => {
    const state = createDemoHairState();
    for (const strand of state.strands) {
      const radialDistance = Math.hypot(...strand.root.map((value, axis) => value / head.radii[axis]));
      const root = strand.root.map((value) => value / radialDistance) as [number, number, number];
      const surfaceStrand = { ...strand, root };
      const samples = fullHairSamples(surfaceStrand, head);
      expect(samples[0].point).toEqual(root);
      const surface = triangles(buildVisibleRibbon(samples, strand.length, 0.006, head));
      expect(surface.length).toBeGreaterThan(0);
      for (const triangle of surface) {
        expect(triangle.getArea()).toBeGreaterThan(0);
        const nearest = triangle.closestPointToPoint(new Vector3(), new Vector3());
        expect([nearest.x, nearest.y, nearest.z].every(Number.isFinite)).toBe(true);
      }
    }
  });
  it('preserves the prior surface and clips correctly across a shared narrowed seam', () => {
    const collider = { center: [0, 0, 0] as const, radii: [1, 1, 1] as const, clearance: 0.018 };
    const polar = (r: number, theta: number): [number, number, number] => [r * Math.cos(theta), r * Math.sin(theta), 0];
    const p0 = polar(1.02, 0.05), p1 = polar(1.02, 0.1);
    const previous = [{ s: 0, point: p0 }, { s: 0.5, point: p1 }, { s: 1, point: polar(1.02, 0.15) }];
    const next = [{ s: 0, point: p0 }, { s: 0.5, point: p1 }, { s: 1, point: polar(1.018, -0.28) }];
    const full = buildRibbonGeometryData(next.map((sample) => sample.point), 0.006, collider);
    expect(full.sampleIndices).toBeDefined();
    const junctionVertices = [...full.sampleIndices!].map((sample, vertex) => ({ sample, vertex }))
      .filter(({ sample, vertex }) => sample === 1 && vertex >= next.length * 2).map(({ vertex }) => vertex);
    expect(junctionVertices).toHaveLength(2);
    for (const vertex of junctionVertices) {
      const attachedSamples = new Set<number>();
      for (let i = 0; i < full.indices.length; i += 3) {
        const triangle = [...full.indices.slice(i, i + 3)];
        if (triangle.includes(vertex)) for (const index of triangle) attachedSamples.add(full.sampleIndices![index]);
      }
      // Each seam vertex is shared by triangles on both sides of the join.
      expect(attachedSamples.has(0)).toBe(true);
      expect(attachedSamples.has(2)).toBe(true);
    }
    const area = (geometry: RibbonGeometryData) => triangles(geometry).reduce((sum, triangle) => sum + triangle.getArea(), 0);
    let seamArea = 0;
    for (const length of [0.25, 0.5]) {
      const oldPrefix = buildVisibleRibbon(previous, length, 0.006, collider);
      const newPrefix = buildVisibleRibbon(next, length, 0.006, collider);
      expect(area(oldPrefix)).toBeGreaterThan(0);
      expect(maxSurfaceDistance(oldPrefix, newPrefix)).toBeLessThan(0.0000002);
      expect(maxSurfaceDistance(newPrefix, oldPrefix)).toBeLessThan(0.0000002);
      expect(Math.abs(area(oldPrefix) - area(newPrefix))).toBeLessThan(1e-8);
      seamArea = area(newPrefix);
    }
    const afterSeam = buildVisibleRibbon(next, 0.75, 0.006, collider);
    const whole = buildVisibleRibbon(next, 1, 0.006, collider);
    expect(area(afterSeam)).toBeGreaterThan(seamArea + 1e-6);
    expect(area(whole)).toBeGreaterThan(area(afterSeam) + 1e-6);
    expect(maxSurfaceDistance(afterSeam, whole)).toBeLessThan(0.0000002);
  });

  it('keeps the non-grid prefix surface within 0.5 mm after re-curling', () => {
    const editor = new HairEditor(createDemoHairState());
    expect(editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 }).changed).toBe(true);
    const strand = () => editor.exportState().strands.find((value) => value.id === 'C')!;
    const beforeSamples = fullHairSamples(strand(), head);
    const before = buildVisibleRibbon(beforeSamples, 0.043, 0.006, head);
    expect(editor.curlRange('C', { startS: 0.043, endS: 0.093, radius: 0.025, pitch: 0.08, phase: 0.3, direction: -1 }).changed).toBe(true);
    const afterSamples = fullHairSamples(strand(), head);
    const after = buildVisibleRibbon(afterSamples, 0.043, 0.006, head);
    expect(new Vector3(...beforeSamples.find((sample) => Math.abs(sample.s - 0.08) < 1e-9)!.point)
      .distanceTo(new Vector3(...afterSamples.find((sample) => Math.abs(sample.s - 0.08) < 1e-9)!.point))).toBeGreaterThan(0.0005);
    expect(maxSurfaceDistance(before, after)).toBeLessThanOrEqual(0.0005);
    expect(maxSurfaceDistance(after, before)).toBeLessThanOrEqual(0.0005);
  });

  it('keeps the prefix surface when non-grid re-curling changes the sampling density', () => {
    for (const [oldRadius, oldPitch, newRadius, newPitch] of [[0.025, 0.08, 0.005, 0.005], [0.005, 0.005, 0.025, 0.08]]) {
      const editor = new HairEditor(createDemoHairState());
      expect(editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: oldRadius, pitch: oldPitch, phase: 0.3, direction: 1 }).changed).toBe(true);
      const strand = () => editor.exportState().strands.find((value) => value.id === 'C')!;
      const start = 0.1137;
      const before = buildVisibleRibbon(fullHairSamples(strand(), head), start, 0.006, head);
      expect(editor.curlRange('C', { startS: start, endS: start + 0.05, radius: newRadius, pitch: newPitch, phase: 0.3, direction: -1 }).changed).toBe(true);
      const after = buildVisibleRibbon(fullHairSamples(strand(), head), start, 0.006, head);
      expect(before.indices.length).toBeGreaterThan(0);
      expect(after.indices.length).toBeGreaterThan(0);
      expect(maxSurfaceDistance(before, after)).toBeLessThanOrEqual(0.0005);
      expect(maxSurfaceDistance(after, before)).toBeLessThanOrEqual(0.0005);
    }
  });

  it('keeps the prefix ribbon collision-safe and within 0.5 mm after a middle re-curl', () => {
    const editor = new HairEditor(createDemoHairState());
    expect(editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 }).changed).toBe(true);
    const strand = () => editor.exportState().strands.find((value) => value.id === 'C')!;
    const beforeSamples = fullHairSamples(strand(), head);
    const before = buildVisibleRibbon(beforeSamples, 0.12, 0.006, head);
    expect(editor.curlRange('C', { startS: 0.12, endS: 0.17, radius: 0.015, pitch: 0.05, phase: 0.8, direction: -1 }).changed).toBe(true);
    const afterSamples = fullHairSamples(strand(), head);
    const after = buildVisibleRibbon(afterSamples, 0.12, 0.006, head);
    const afterFull = buildVisibleRibbon(afterSamples, strand().length, 0.006, head);
    expect(new Vector3(...beforeSamples.find((sample) => Math.abs(sample.s - 0.16) < 1e-9)!.point)
      .distanceTo(new Vector3(...afterSamples.find((sample) => Math.abs(sample.s - 0.16) < 1e-9)!.point))).toBeGreaterThan(0.0005);

    // Check the whole triangle, not only its vertices: an edge or interior can cross the ellipsoid.
    for (const geometry of [before, after, afterFull]) {
      for (const triangle of triangles(geometry)) {
        const normalized = [triangle.a, triangle.b, triangle.c].map((p) => new Vector3(
          (p.x - head.center[0]) / head.radii[0],
          (p.y - head.center[1]) / head.radii[1],
          (p.z - head.center[2]) / head.radii[2],
        ));
        const scaled = new Triangle(normalized[0], normalized[1], normalized[2]);
        const origin = new Vector3();
        const distance = scaled.getArea() > 1e-12
          ? scaled.closestPointToPoint(origin, new Vector3()).length()
          : Math.min(...normalized.map((point, index) => {
            const next = normalized[(index + 1) % 3];
            return point.distanceToSquared(next) < 1e-20 ? point.length() : new Line3(point, next).closestPointToPoint(origin, true, new Vector3()).length();
          }));
        expect(distance).toBeGreaterThanOrEqual(1 - 1e-6);
      }
    }

    // Compare in both directions so changes to the surface cannot be hidden by clipping.
    expect(maxSurfaceDistance(before, after)).toBeLessThanOrEqual(0.0005);
    expect(maxSurfaceDistance(after, before)).toBeLessThanOrEqual(0.0005);
  });

  it('keeps the cut and grown ribbon on the original curved surface, including undo and redo', () => {
    const editor = new HairEditor(createDemoHairState());
    editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 });
    const strand = () => editor.exportState().strands.find((value) => value.id === 'C')!;
    const full = fullHairSamples(strand(), head);
    const original = triangles(buildRibbonGeometryData(full.map((sample) => sample.point), 0.006, head));
    const verify = () => {
      const visible = buildVisibleRibbon(fullHairSamples(strand(), head), strand().length, 0.006, head);
      expect(visible.indices.length).toBeGreaterThan(0);
      const nearest = new Vector3();
      for (let i = 0; i < visible.positions.length; i += 3) {
        const p = new Vector3().fromArray(visible.positions, i);
        const distance = Math.min(...original.map((triangle) => triangle.closestPointToPoint(p, nearest).distanceTo(p)));
        expect(distance).toBeLessThan(0.000001);
      }
    };
    editor.cutAt('C', 0.1973);
    verify();
    editor.growBy('C', 0.05);
    verify();
    editor.undo();
    verify();
    editor.redo();
    verify();
  });
});

it('does not add degenerate triangles when a cut lands exactly on a sample', () => {
  const farHead = { center: [100, 100, 100] as const, radii: [1, 1, 1] as const, clearance: 0 };
  const samples = [
    { s: 0, point: [0, 0, 0] as const },
    { s: 0.1, point: [0, -0.1, 0] as const },
    { s: 0.2, point: [0, -0.2, 0.03] as const },
  ];
  const output = buildVisibleRibbon(samples, 0.1, 0.006, farHead);
  const surface = triangles(output);
  expect(surface).toHaveLength(2);
  expect(surface.every((triangle) => triangle.getArea() > 1e-8)).toBe(true);
  const original = triangles(buildRibbonGeometryData(samples.map((sample) => sample.point), 0.006, farHead));
  expect(surface.reduce((sum, triangle) => sum + triangle.getArea(), 0)).toBeCloseTo(original[0].getArea() + original[1].getArea(), 9);
});

it('keeps the original ribbon surface when a curled non-grid tail grows beyond its recording', () => {
  const base = createDemoHairState();
  const editor = new HairEditor({ ...base, strands: base.strands.map((strand) => strand.id === 'C' ? { ...strand, maximumLength: strand.length } : strand) });
  editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.7, direction: -1 });
  editor.growBy('C', 0.213);
  const strand = () => editor.exportState().strands.find((item) => item.id === 'C')!;
  const ribbon = () => buildVisibleRibbon(fullHairSamples(strand(), head), strand().length, 0.006, head);
  const before = ribbon();
  editor.growBy('C', 0.05);
  const afterTriangles = triangles(ribbon());
  const nearest = new Vector3();
  for (let i = 0; i < before.positions.length; i += 3) {
    const p = new Vector3().fromArray(before.positions, i);
    expect(Math.min(...afterTriangles.map((triangle) => triangle.closestPointToPoint(p, nearest).distanceTo(p)))).toBeLessThanOrEqual(0.0005);
  }
});

it('restores extended straight and curled ribbons after saving, loading and redo', async () => {
  const { parseEditorHistory } = await import('./hair-core');
  for (const curled of [false, true]) {
    const base = createDemoHairState();
    const editor = new HairEditor({ ...base, strands: base.strands.map((strand) => strand.id === 'C' ? { ...strand, maximumLength: strand.length } : strand) });
    if (curled) editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.025, pitch: 0.08, phase: 0.7, direction: 1 });
    editor.cutAt('C', 0.2);
    editor.growBy('C', 0.463);
    const render = (source: HairEditor) => {
      const strand = source.exportState().strands.find((value) => value.id === 'C')!;
      return buildVisibleRibbon(fullHairSamples(strand, head), strand.length, 0.006, head);
    };
    const original = render(editor);
    const history = parseEditorHistory(JSON.stringify(editor.exportHistory()))!;
    const reloaded = new HairEditor(history.current, history);
    expect(render(reloaded)).toEqual(original);
    reloaded.undo();
    expect(reloaded.exportState().strands.find((value) => value.id === 'C')?.length).toBeCloseTo(0.2);
    reloaded.redo();
    expect(render(reloaded)).toEqual(original);
  }
});

it('continues a saved curl whose recorded end exceeds the tail within tolerance', async () => {
  const { parseEditorHistory, parseHairState } = await import('./hair-core');
  const { restTangentAt } = await import('./arc-length');
  const base = createDemoHairState();
  const savedState = { ...base, strands: base.strands.map((strand) => strand.id === 'C' ? {
    ...strand, length: 0.6, maximumLength: 0.6,
    curls: [{ startS: 0.04, endS: 0.6000000005, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 as const }],
  } : strand) };
  const savedText = JSON.stringify(savedState);
  const parsed = parseHairState(savedText);
  expect(parsed).toBeDefined();
  expect(JSON.stringify(parsed)).toBe(savedText);
  const editor = new HairEditor(parsed!);
  const strand = (source: HairEditor) => source.exportState().strands.find((item) => item.id === 'C')!;
  const render = (source: HairEditor) => {
    const current = strand(source);
    return buildVisibleRibbon(fullHairSamples(current, head), current.length, 0.006, head);
  };
  const before = render(editor);
  expect(editor.exportState()).toEqual(parsed);
  expect(editor.growBy('C', 0.05).changed).toBe(true);
  const grown = strand(editor);
  expect(grown.curls[0].endS).toBeCloseTo(0.65, 10);
  const tangentA = restTangentAt(grown, 0.62), tangentB = restTangentAt(grown, 0.64);
  expect(tangentA.reduce((sum, value, index) => sum + value * tangentB[index], 0)).toBeLessThan(0.99);
  const after = render(editor);
  expect(maxSurfaceDistance(before, after)).toBeLessThanOrEqual(0.0005);
  expect(editor.exportState().strands.filter((item) => item.id !== 'C')).toEqual(parsed!.strands.filter((item) => item.id !== 'C'));
  const saved = parseEditorHistory(JSON.stringify(editor.exportHistory()));
  expect(saved).toBeDefined();
  const restored = new HairEditor(saved!.current, saved!);
  expect(render(restored)).toEqual(after);
  restored.undo();
  expect(restored.exportState()).toEqual(parsed);
  expect(render(restored)).toEqual(before);
  restored.redo();
  expect(render(restored)).toEqual(after);
});

it('keeps an actual straight tail when the curl stops just before the recorded end', async () => {
  const { parseHairState } = await import('./hair-core');
  const { restTangentAt } = await import('./arc-length');
  const base = createDemoHairState();
  const savedState = { ...base, strands: base.strands.map((strand) => strand.id === 'C' ? {
    ...strand, length: 0.6, maximumLength: 0.6,
    curls: [{ startS: 0.04, endS: 0.5999999995, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 as const }],
  } : strand) };
  const parsed = parseHairState(JSON.stringify(savedState));
  expect(parsed).toBeDefined();
  const editor = new HairEditor(parsed!);
  const previous = editor.exportState().strands.find((item) => item.id === 'C')!;
  expect(editor.growBy('C', 0.05).changed).toBe(true);
  const grown = editor.exportState().strands.find((item) => item.id === 'C')!;
  expect(grown.curls).toEqual(previous.curls);
  const tangentA = restTangentAt(grown, 0.61), tangentB = restTangentAt(grown, 0.64);
  expect(tangentA.reduce((sum, value, index) => sum + value * tangentB[index], 0)).toBeGreaterThan(0.999999);
});

it('keeps the visible surface when a covered terminal record needs a new curl continuation', async () => {
  const { parseEditorHistory, parseHairState } = await import('./hair-core');
  const base = createDemoHairState();
  const first = { startS: 0.04, endS: 0.6, radius: 0.025, pitch: 0.08, phase: 0.3, direction: 1 as const };
  const covered = { startS: 0.5999999995, endS: 0.6000000005, radius: 0.04, pitch: 0.12, phase: 0.8, direction: -1 as const };
  const state = { ...base, strands: base.strands.map((strand) => strand.id === 'C' ? { ...strand, length: 0.6, maximumLength: 0.6, curls: [first, covered] } : strand) };
  const editor = new HairEditor(parseHairState(JSON.stringify(state))!);
  const render = (source: HairEditor) => {
    const strand = source.exportState().strands.find((item) => item.id === 'C')!;
    return buildVisibleRibbon(fullHairSamples(strand, head), strand.length, 0.006, head);
  };
  const before = render(editor);
  expect(editor.growBy('C', 0.05).changed).toBe(true);
  const after = render(editor);
  expect(maxSurfaceDistance(before, after)).toBeLessThanOrEqual(0.0005);
  const history = parseEditorHistory(JSON.stringify(editor.exportHistory()));
  expect(history).toBeDefined();
  const restored = new HairEditor(history!.current, history!);
  expect(render(restored)).toEqual(after);
  restored.undo(); expect(render(restored)).toEqual(before);
  restored.redo(); expect(render(restored)).toEqual(after);
});

it('keeps a real narrowed seam through cut, growth and saved history', async () => {
  const { parseEditorHistory } = await import('./hair-core');
  for (const cut of [0.4175, 0.42, 0.4225]) {
    const editor = new HairEditor(createDemoHairState());
    expect(editor.curlRange('D', { startS: 0.01, endS: 0.3, radius: 0.04, pitch: 0.12, phase: 1.24, direction: -1 }).changed).toBe(true);
    expect(editor.growBy('D', 0.14).changed).toBe(true);
    const strand = (source: HairEditor) => source.exportState().strands.find((item) => item.id === 'D')!;
    const beforeStrand = strand(editor);
    const samples = fullHairSamples(beforeStrand, head);
    const full = buildRibbonGeometryData(samples.map((sample) => sample.point), 0.006, head);
    expect(full.sampleIndices).toBeDefined();
    const seamSamples = [...full.sampleIndices!.slice(samples.length * 2)].map((index) => samples[index].s);
    expect(seamSamples.some((s) => Math.abs(s - 0.42) < 1e-9)).toBe(true);
    const render = (source: HairEditor) => {
      const current = strand(source);
      return buildVisibleRibbon(fullHairSamples(current, head), current.length, 0.006, head);
    };
    const fullRibbon = render(editor);
    const expectedCut = buildVisibleRibbon(samples, cut, 0.006, head);
    for (const geometry of [fullRibbon, expectedCut]) {
      for (const triangle of triangles(geometry)) {
        const normalized = [triangle.a, triangle.b, triangle.c].map((p) => new Vector3(
          (p.x - head.center[0]) / head.radii[0], (p.y - head.center[1]) / head.radii[1], (p.z - head.center[2]) / head.radii[2],
        ));
        const scaled = new Triangle(normalized[0], normalized[1], normalized[2]);
        const origin = new Vector3();
        const distance = scaled.getArea() > 1e-12
          ? scaled.closestPointToPoint(origin, new Vector3()).length()
          : Math.min(...normalized.map((point, index) => {
            const next = normalized[(index + 1) % 3];
            return point.distanceToSquared(next) < 1e-20 ? point.length() : new Line3(point, next).closestPointToPoint(origin, true, new Vector3()).length();
          }));
        expect(distance).toBeGreaterThanOrEqual(1 - 1e-6);
      }
    }
    expect(editor.cutAt('D', cut).changed).toBe(true);
    expect(render(editor)).toEqual(expectedCut);
    expect(editor.growBy('D', 0.44 - cut).changed).toBe(true);
    expect(strand(editor).length).toBeCloseTo(0.44);
    expect(render(editor)).toEqual(fullRibbon);
    const saved = parseEditorHistory(JSON.stringify(editor.exportHistory()));
    expect(saved).toBeDefined();
    const restored = new HairEditor(saved!.current, saved!);
    expect(render(restored)).toEqual(fullRibbon);
    restored.undo(); expect(render(restored)).toEqual(expectedCut);
    restored.redo(); expect(render(restored)).toEqual(fullRibbon);
  }
});

it('keeps small tight curls within 0.5 mm when extending a non-grid recorded tip', () => {
  const base = createDemoHairState();
  const editor = new HairEditor({ ...base, strands: base.strands.map((strand) => strand.id === 'C' ? { ...strand, maximumLength: strand.length } : strand) });
  editor.curlRange('C', { startS: 0.04, endS: 0.4, radius: 0.005, pitch: 0.02, phase: 1.24, direction: -1 });
  editor.growBy('C', 0.205);
  const strand = () => editor.exportState().strands.find((item) => item.id === 'C')!;
  const ribbon = () => buildVisibleRibbon(fullHairSamples(strand(), head), strand().length, 0.006, head);
  const before = ribbon();
  editor.growBy('C', 0.05);
  const after = triangles(ribbon());
  const nearest = new Vector3();
  for (let i = 0; i < before.positions.length; i += 3) {
    const p = new Vector3().fromArray(before.positions, i);
    expect(Math.min(...after.map((triangle) => triangle.closestPointToPoint(p, nearest).distanceTo(p)))).toBeLessThanOrEqual(0.0005);
  }
});
