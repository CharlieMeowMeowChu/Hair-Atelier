// REJECTED EXPERIMENT: numerical surface probe, not imported by the game.
// Compare triangle vertices, edge midpoints and centroids in both directions;
// this is not an exact Hausdorff distance or a device acceptance test.
import { Line3, Triangle, Vector3 } from 'three';
import { createDemoHairState, HairEditor } from '../src/hair-core';
import { buildVisibleRibbon } from '../src/visible-ribbon';
import type { RibbonGeometryData } from '../src/ribbon-geometry';
import { head, prefix } from './experimental-transport-metrics';
import { sample, solve } from './experimental-local-pose-core';

function triangles(geometry: RibbonGeometryData): Triangle[] {
  const vertex = (index: number) => new Vector3().fromArray(geometry.positions, index * 3);
  const result: Triangle[] = [];
  for (let i = 0; i < geometry.indices.length; i += 3) {
    result.push(new Triangle(vertex(geometry.indices[i]), vertex(geometry.indices[i + 1]), vertex(geometry.indices[i + 2])));
  }
  return result;
}

function distanceToTriangle(point: Vector3, triangle: Triangle): number {
  if (triangle.getArea() > 1e-12) return triangle.closestPointToPoint(point, new Vector3()).distanceTo(point);
  const edges = [[triangle.a, triangle.b], [triangle.b, triangle.c], [triangle.c, triangle.a]];
  return Math.min(...edges.map(([a, b]) => a.distanceToSquared(b) < 1e-20
    ? a.distanceTo(point)
    : new Line3(a, b).closestPointToPoint(point, true, new Vector3()).distanceTo(point)));
}

function directedDistance(source: Triangle[], target: Triangle[]): number {
  if (!source.length || !target.length) return Infinity;
  let maximum = 0;
  for (const { a, b, c } of source) {
    const samples = [a, b, c, a.clone().add(b).multiplyScalar(0.5), b.clone().add(c).multiplyScalar(0.5),
      c.clone().add(a).multiplyScalar(0.5), a.clone().add(b).add(c).multiplyScalar(1 / 3)];
    for (const point of samples) {
      let closest = Infinity;
      for (const triangle of target) closest = Math.min(closest, distanceToTriangle(point, triangle));
      maximum = Math.max(maximum, closest);
    }
  }
  return maximum;
}

let seed = 0x6c4d289;
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
let count = 0, empty = 0, surfaceOver = 0, maxSurfaceMm = 0, maxCenterMm = 0;
let worst: unknown;
const started = performance.now();
for (const id of ['A', 'B', 'C', 'D']) {
  for (let i = 0; i < 50; i += 1) {
    const editor = new HairEditor(createDemoHairState());
    const strand = () => editor.exportState().strands.find((value) => value.id === id)!;
    const first = { startS: .04 + random() * .025, endS: .22 + random() * .06, radius: .025, pitch: .08,
      phase: .3, direction: (random() < .5 ? -1 : 1) as -1 | 1 };
    if (!editor.curlRange(id, first).changed) throw new Error('First curl failed');
    const before = strand(), start = .001 + random() * .11, end = Math.min(.26, start + .02 + random() * .09);
    const second = { startS: start, endS: end, radius: .025, pitch: .08, phase: .3,
      direction: (random() < .5 ? -1 : 1) as -1 | 1 };
    if (!editor.curlRange(id, second).changed) throw new Error('Second curl failed');
    const after = strand(), oldPose = solve(sample(before), 150, .1);
    const raw = sample(after, [...oldPose.filter((value) => value.s <= start).map((value) => value.s), start]);
    const newPose = solve(raw, 150, .1, { samples: oldPose, end: start });
    maxCenterMm = Math.max(maxCenterMm, prefix(oldPose, newPose, start));
    const oldSurface = triangles(buildVisibleRibbon(oldPose, start, .006, head));
    const newSurface = triangles(buildVisibleRibbon(newPose, start, .006, head));
    if (!oldSurface.length || !newSurface.length) { empty += 1; random(); continue; }
    const difference = Math.max(directedDistance(oldSurface, newSurface), directedDistance(newSurface, oldSurface)) * 1000;
    count += 1;
    if (difference > .5) surfaceOver += 1;
    if (difference > maxSurfaceMm) {
      maxSurfaceMm = difference;
      worst = { id, i, first, second, surfaceMm: difference, triangles: [oldSurface.length, newSurface.length] };
    }
    random(); // Keep the same seed sequence as the existing 200-case matrix.
  }
}
console.log(JSON.stringify({ status: 'REJECTED_EXPERIMENT', cases: count, empty, surfaceOver0_5: surfaceOver,
  maxSurfaceMm, maxCenterMm, worst, seconds: (performance.now() - started) / 1000 }));
