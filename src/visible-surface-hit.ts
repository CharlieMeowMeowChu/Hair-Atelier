import { type Mesh, type Object3D, type Raycaster, type Vector3 } from 'three';
import { materialCoordinateAtSurfaceHit } from './surface-material';

export type VisibleSurfaceHit =
  | { kind: 'miss' | 'blocked' }
  | { kind: 'hit'; strandId: string; s: number; point: Vector3; distance: number };

/** Exact pointer ray only. Ribbons must contain all currently visible hair. */
export function visibleSurfaceHit(ray: Raycaster, ribbons: Mesh[], head: Object3D): VisibleSurfaceHit {
  const hit = ray.intersectObjects(ribbons, false)[0];
  if (!hit) return { kind: 'miss' };
  const obstruction = ray.intersectObject(head, true)[0];
  if (obstruction && obstruction.distance < hit.distance - 1e-7) return { kind: 'blocked' };
  const geometry = (hit.object as Mesh).geometry;
  const materialS: unknown = geometry.userData.materialS;
  const strandId: unknown = hit.object.userData.strandId;
  if (!(materialS instanceof Float64Array) || typeof strandId !== 'string' || !strandId) return { kind: 'blocked' };
  const s = materialCoordinateAtSurfaceHit(hit, materialS);
  if (s === undefined) return { kind: 'blocked' };
  return { kind: 'hit', strandId, s, point: hit.point, distance: hit.distance };
}
