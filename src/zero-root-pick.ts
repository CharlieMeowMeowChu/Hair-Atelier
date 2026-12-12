import { Vector3, type Intersection, type Line, type Raycaster } from 'three';

/**
 * Zero-length guides have one real centreline point and no raycastable line
 * segment. Produce transient point hits for the growth tool only; no geometry,
 * material coordinate or editable hair data is created.
 */
export function zeroRootHits(raycaster: Raycaster, lines: readonly Line[]): Intersection[] {
  const threshold = raycaster.params.Line?.threshold ?? 1;
  const hits: Intersection[] = [];
  for (const line of lines) {
    const { sampleS } = line.userData as { sampleS?: readonly number[] };
    const position = line.geometry.getAttribute('position');
    if (!position || position.count !== 1 || !Array.isArray(sampleS) || sampleS.length !== 1 || sampleS[0] !== 0) continue;
    const point = line.localToWorld(new Vector3(position.getX(0), position.getY(0), position.getZ(0)));
    const alongRay = point.clone().sub(raycaster.ray.origin).dot(raycaster.ray.direction);
    if (alongRay < raycaster.near || alongRay > raycaster.far ||
        raycaster.ray.distanceSqToPoint(point) > threshold * threshold) continue;
    hits.push({ distance: alongRay, point, object: line });
  }
  return hits;
}
