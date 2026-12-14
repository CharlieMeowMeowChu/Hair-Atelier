// Isolated numerical probe. Not imported by the application and not device acceptance.
import { Triangle, Vector3 } from 'three';
import { route } from './experimental-transport-route';
import { pointAt, type GuideStrand } from '../src/hair-core';
import { fullHairSamples, fullHairGridSegments } from '../src/visible-hair';
import { terminalRecordedCurlIndex } from '../src/arc-boundaries';
import { curlContinuationFrame } from '../src/arc-length';
import { baseGridStepMeters, gridCoordinates } from '../src/curl-sampling-grid';
import { type HairCollisionSample } from '../src/head-collision';
import { buildVisibleRibbon } from '../src/visible-ribbon';
export const head = { center: [0, 0, 0] as const, radii: [.22, .2464, .2024] as const, clearance: .018 };
export function make(strand: GuideStrand, fine: boolean, transportFraction: 0.5 | 1): HairCollisionSample[] {
    if (!fine) return fullHairSamples(strand, head);
    const segments = fullHairGridSegments(strand.maximumLength), horizon = segments * baseGridStepMeters, index = terminalRecordedCurlIndex(strand);
    let curls = strand.curls;
    if (index !== undefined && index === curls.length - 1) curls = curls.map((c, i) => i === index ? { ...c, endS: horizon } : c);
    else if (index !== undefined) { const frame = curlContinuationFrame(strand, strand.maximumLength); if (frame) curls = [...curls, { ...curls[index], startS: strand.maximumLength, endS: horizon, frameRoll: frame.roll }]; }
    const full = { ...strand, curls, length: horizon, maximumLength: horizon };
    return route(gridCoordinates(full, segments).map(s => ({ s, point: pointAt(full, s) })), head, transportFraction);
}
function at(path: readonly HairCollisionSample[], s: number): number[] {
  const index = path.findIndex((point) => point.s >= s - 1e-14);
  if (index < 0) throw new Error(`Point missing at ${s}`);
  if (index === 0) return [...path[0].point];
  const a = path[index - 1], b = path[index], t = (s - a.s) / (b.s - a.s);
  return a.point.map((value, axis) => value + (b.point[axis] - value) * t);
}

// Difference is piecewise linear; its maximum norm occurs at a knot.
export function prefix(before: HairCollisionSample[], after: HairCollisionSample[], end: number): number {
  const knots = [...new Set([0, end, ...before.map((p) => p.s).filter((s) => s < end),
    ...after.map((p) => p.s).filter((s) => s < end)])];
  return Math.max(...knots.map((s) => {
    const a = at(before, s), b = at(after, s);
    return Math.hypot(...a.map((value, axis) => value - b[axis]));
  })) * 1000;
}

// Twenty-one material points; pair distances ignore rigid translation and rotation.
export function pair(before: HairCollisionSample[], after: HairCollisionSample[], start: number, end: number): number {
  const a: number[][] = [], b: number[][] = [];
  for (let i = 0; i <= 20; i += 1) {
    const s = start + (end - start) * i / 20;
    a.push(at(before, s));
    b.push(at(after, s));
  }
  let delta = 0;
  for (let i = 0; i < a.length; i += 1) for (let j = 0; j < i; j += 1) {
    const x = Math.hypot(...a[i].map((value, axis) => value - a[j][axis]));
    const y = Math.hypot(...b[i].map((value, axis) => value - b[j][axis]));
    delta = Math.max(delta, Math.abs(x - y));
  }
  return delta * 1000;
}

export function safeRibbon(samples: HairCollisionSample[], length: number): { min: number; triangles: number } {
  const mesh = buildVisibleRibbon(samples, length, .006, head);
  let min = Infinity;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const vertex = (n: number) => new Vector3().fromArray(mesh.positions, mesh.indices[i + n] * 3).divide(new Vector3(...head.radii));
    const triangle = new Triangle(vertex(0), vertex(1), vertex(2));
    const distance = triangle.closestPointToPoint(new Vector3(), new Vector3()).length();
    if (!Number.isFinite(distance)) throw new Error('Non-finite ribbon triangle');
    min = Math.min(min, distance);
  }
  return { min, triangles: mesh.indices.length / 3 };
}
