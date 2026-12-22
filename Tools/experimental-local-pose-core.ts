// REJECTED EXPERIMENT ONLY: shared helper for isolated numerical probes.
// Not used by the game; no claim of collision safety or convergence.
import { Vector3 } from 'three';
import { pointAt, type GuideStrand } from '../src/hair-core';
import { fullHairGridSegments } from '../src/visible-hair';
import { terminalRecordedCurlIndex } from '../src/arc-boundaries';
import { curlContinuationFrame } from '../src/arc-length';
import { baseGridStepMeters, gridCoordinates } from '../src/curl-sampling-grid';
import type { HairCollisionSample } from '../src/head-collision';
import { head } from './experimental-transport-metrics';
import { route } from './experimental-transport-route';

const vector = (point: readonly number[]) => new Vector3(...point as [number, number, number]);
const tuple = (point: Vector3): [number, number, number] => [point.x, point.y, point.z];

// Rebuild the same complete material horizon used by the current renderer.
// Optionally preserve every old prefix knot in the new sample grid.
export function sample(strand: GuideStrand, extra: readonly number[] = []): HairCollisionSample[] {
  const segments = fullHairGridSegments(strand.maximumLength);
  const horizon = segments * baseGridStepMeters;
  const terminal = terminalRecordedCurlIndex(strand);
  let curls = strand.curls;
  if (terminal !== undefined && terminal === curls.length - 1) {
    curls = curls.map((curl, i) => i === terminal ? { ...curl, endS: horizon } : curl);
  } else if (terminal !== undefined) {
    const frame = curlContinuationFrame(strand, strand.maximumLength);
    if (frame) curls = [...curls, { ...curls[terminal], startS: strand.maximumLength, endS: horizon, frameRoll: frame.roll }];
  }
  const full = { ...strand, curls, length: horizon, maximumLength: horizon };
  return [...new Set([...gridCoordinates(full, segments), ...extra])]
    .sort((a, b) => a - b).map((s) => ({ s, point: pointAt(full, s) }));
}

// This intentionally simple fixed-iteration solver is a counterexample probe,
// not a safe production solver: it does not handle ears or prove convergence.
export function solve(raw: HairCollisionSample[], iterations: number, bend: number,
  pin?: { samples: HairCollisionSample[]; end: number }): HairCollisionSample[] {
  const initial = route(raw, head, 1);
  const points = initial.map((item) => vector(item.point));
  const source = raw.map((item) => vector(item.point));
  const radii = vector(head.radii), root = points[0].clone();
  const fixed = raw.map((item) => Boolean(pin && item.s <= pin.end + 1e-12));
  function oldAt(s: number): Vector3 {
    const old = pin!.samples, index = old.findIndex((item) => item.s >= s - 1e-13);
    if (index < 0) throw new Error('Pin position beyond old path');
    if (index === 0) return vector(old[0].point);
    const t = (s - old[index - 1].s) / (old[index].s - old[index - 1].s);
    return vector(old[index - 1].point).lerp(vector(old[index].point), t);
  }
  for (let i = 0; i < points.length; i += 1) if (fixed[i]) points[i] = oldAt(raw[i].s);
  const adjacent = source.slice(1).map((point, i) => point.distanceTo(source[i]));
  const bending = source.slice(2).map((point, i) => point.distanceTo(source[i]));
  function constrain(a: number, b: number, length: number, factor: number): void {
    const delta = points[b].clone().sub(points[a]), distance = delta.length();
    if (distance < 1e-15) return;
    const error = (distance - length) * factor / distance;
    const wa = fixed[a] || a === 0 ? 0 : 1, wb = fixed[b] ? 0 : 1, sum = wa + wb;
    if (!sum) return;
    points[b].addScaledVector(delta, -error * wb / sum);
    points[a].addScaledVector(delta, error * wa / sum);
  }
  function pushOutside(i: number): void {
    const normalised = points[i].clone().divide(radii), length = normalised.length();
    if (length < 1.025 && length > 1e-15) points[i].copy(normalised.multiplyScalar(1.025 / length).multiply(radii));
  }
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    for (let i = 0; i < bending.length; i += 1) constrain(i, i + 2, bending[i], bend);
    for (let i = 0; i < adjacent.length; i += 1) constrain(i, i + 1, adjacent[i], 1);
    for (let i = adjacent.length - 1; i >= 0; i -= 1) constrain(i, i + 1, adjacent[i], 1);
    for (let i = 1; i < points.length; i += 1) if (!fixed[i]) pushOutside(i);
    if (!fixed[0]) points[0].copy(root);
  }
  return raw.map((item, i) => ({ s: item.s, point: tuple(points[i]) }));
}
