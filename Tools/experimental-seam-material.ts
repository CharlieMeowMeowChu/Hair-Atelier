// Experimental geometry only; this module is not imported by the game.
import type { Triangle, Vector3 } from 'three';

export type TaggedVertex = { point: Vector3; s: number };
export type TaggedFace = [TaggedVertex, TaggedVertex, TaggedVertex];

export function tagBridge(bridge: readonly Triangle[], old: readonly Vector3[], next: readonly Vector3[], start: number, end: number): TaggedFace[] {
  const oldVertices = new Set(old), nextVertices = new Set(next);
  if ([...oldVertices].some((point) => nextVertices.has(point))) throw new Error('Bridge boundary identity is ambiguous');
  const tag = (point: Vector3): TaggedVertex => {
    if (oldVertices.has(point)) return { point, s: start };
    if (nextVertices.has(point)) return { point, s: end };
    throw new Error('Bridge vertex has no material identity');
  };
  return bridge.map((triangle) => [tag(triangle.a), tag(triangle.b), tag(triangle.c)]);
}
