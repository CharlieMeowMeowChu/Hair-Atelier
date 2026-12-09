import { Matrix4, SphereGeometry, Vector3 } from 'three';
import type { HairCollisionSample } from '../src/head-collision';

/** A plane points out of the convex mesh; its interior has signed distance <= 0. */
interface Plane { readonly normal: Vector3; readonly offset: number }
export interface EarMesh { readonly side: 'left' | 'right'; readonly planes: readonly Plane[] }
export interface MaterialInterval { readonly startS: number; readonly endS: number }

// Match main.ts exactly: the two ears are SphereGeometry(0.045,16,12),
// scaled to (0.62,1,0.5), then translated to (+/-0.218,0.025,0).
// Hair and headRig rotate together, so their shared local coordinates suffice.
export function demoEarMesh(side: 'left' | 'right'): EarMesh {
  const geometry = new SphereGeometry(0.045, 16, 12);
  const positions = geometry.getAttribute('position');
  const indices = geometry.getIndex();
  if (!indices) throw new Error('Expected an indexed ear mesh');
  const center = new Vector3(side === 'left' ? -0.218 : 0.218, 0.025, 0);
  const transform = new Matrix4().makeScale(0.62, 1, 0.5).setPosition(center);
  const vertex = (index: number) => new Vector3().fromBufferAttribute(positions, index).applyMatrix4(transform);
  const planes: Plane[] = [];
  for (let index = 0; index < indices.count; index += 3) {
    const a = vertex(indices.getX(index)), b = vertex(indices.getX(index + 1)), c = vertex(indices.getX(index + 2));
    const normal = b.clone().sub(a).cross(c.clone().sub(a));
    if (normal.lengthSq() < 1e-24) continue; // duplicate pole vertices
    normal.normalize();
    if (normal.dot(a.clone().sub(center)) < 0) normal.negate();
    planes.push({ normal, offset: -normal.dot(a) });
  }
  geometry.dispose();
  if (!planes.length) throw new Error('Ear mesh has no usable faces');
  return { side, planes };
}

/**
 * Clip a segment against all mesh-face half spaces. SphereGeometry is convex,
 * so this detects both crossings and a segment completely inside the ear.
 * Contacts within 0.1 micrometre of a face are excluded to avoid reporting numerical
 * touching as penetration. This is not a general non-convex mesh algorithm.
 */
function clipSegment(a: Vector3, b: Vector3, planes: readonly Plane[]): [number, number] | undefined {
  const innerMargin = 1e-7;
  let enter = 0, exit = 1;
  for (const { normal, offset } of planes) {
    const start = normal.dot(a) + offset + innerMargin;
    const end = normal.dot(b) + offset + innerMargin;
    if (start > 0 && end > 0) return undefined;
    if (start <= 0 && end <= 0) continue;
    const crossing = start / (start - end);
    if (start > 0) enter = Math.max(enter, crossing);
    else exit = Math.min(exit, crossing);
    if (enter >= exit) return undefined;
  }
  return exit - enter > 1e-12 ? [enter, exit] : undefined;
}

/** Return ordered, merged material-coordinate ranges inside one ear mesh. */
export function earPenetrationRanges(samples: readonly HairCollisionSample[], ear: EarMesh): MaterialInterval[] {
  const ranges: MaterialInterval[] = [];
  for (let i = 1; i < samples.length; i += 1) {
    const a = samples[i - 1], b = samples[i];
    if (!Number.isFinite(a.s) || !Number.isFinite(b.s) || b.s < a.s ||
      !a.point.every(Number.isFinite) || !b.point.every(Number.isFinite)) throw new Error('Invalid visible hair samples');
    const clipped = clipSegment(new Vector3(...a.point), new Vector3(...b.point), ear.planes);
    if (!clipped) continue;
    const next = { startS: a.s + (b.s - a.s) * clipped[0], endS: a.s + (b.s - a.s) * clipped[1] };
    const previous = ranges.at(-1);
    if (previous && next.startS <= previous.endS + 1e-10) {
      ranges[ranges.length - 1] = { startS: previous.startS, endS: Math.max(previous.endS, next.endS) };
    } else ranges.push(next);
  }
  return ranges;
}
