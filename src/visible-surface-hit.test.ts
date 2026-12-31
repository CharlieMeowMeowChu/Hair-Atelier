import { describe, expect, it } from 'vitest';
import { BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, Raycaster, SphereGeometry, Vector2, Vector3 } from 'three';
import { visibleSurfaceHit } from './visible-surface-hit';

function ribbon(id: string, z: number, s: number): Mesh {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, z, 1, -1, z, 0, 1, z]), 3));
  geometry.setIndex([0, 1, 2]);
  geometry.userData.materialS = new Float64Array([s, s, s]);
  const mesh = new Mesh(geometry, new MeshBasicMaterial({ side: DoubleSide }));
  mesh.userData.strandId = id;
  mesh.updateMatrixWorld(true);
  return mesh;
}
function ray(): Raycaster { return new Raycaster(new Vector3(0, 0, 3), new Vector3(0, 0, -1)); }

describe('direct visible surface hit', () => {
  it('returns the frontmost triangle and its material coordinate even for the same strand', () => {
    const front = ribbon('A', 1, .02), rear = ribbon('A', 0, .3);
    const result = visibleSurfaceHit(ray(), [rear, front], new Group());
    expect(result.kind).toBe('hit');
    if (result.kind !== 'hit') return;
    expect(result.strandId).toBe('A');
    expect(result.s).toBeCloseTo(.02, 12);
    expect(result.point.z).toBeCloseTo(1, 12);
  });
  it('resolves two overlapping triangles within one ribbon', () => {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([
      -1, -1, 0, 1, -1, 0, 0, 1, 0,
      -1, -1, 1, 1, -1, 1, 0, 1, 1,
    ]), 3));
    geometry.userData.materialS = new Float64Array([.3, .3, .3, .02, .02, .02]);
    const mesh = new Mesh(geometry, new MeshBasicMaterial({ side: DoubleSide }));
    mesh.userData.strandId = 'A'; mesh.updateMatrixWorld(true);
    const hit = visibleSurfaceHit(ray(), [mesh], new Group());
    expect(hit.kind).toBe('hit');
    if (hit.kind === 'hit') expect(hit.s).toBeCloseTo(.02, 12);
  });
  it('blocks hair hidden by head geometry, and distinguishes an empty ray', () => {
    const head = new Mesh(new SphereGeometry(.3), new MeshBasicMaterial());
    head.position.z = 1.5; head.updateMatrixWorld(true);
    expect(visibleSurfaceHit(ray(), [ribbon('A', 1, .02)], head).kind).toBe('blocked');
    expect(visibleSurfaceHit(ray(), [], head).kind).toBe('miss');
  });
  it('does not fall through a front triangle with missing or invalid coordinates', () => {
    const front = ribbon('A', 1, .02), back = ribbon('B', 0, .3);
    delete front.geometry.userData.materialS;
    expect(visibleSurfaceHit(ray(), [back, front], new Group()).kind).toBe('blocked');
    front.geometry.userData.materialS = new Float64Array([NaN, 0, 0]);
    expect(visibleSurfaceHit(ray(), [back, front], new Group()).kind).toBe('blocked');
  });
  it('distinguishes a head-occluded part of a triangle from its visible edge', () => {
    const hairGeometry = new BufferGeometry();
    hairGeometry.setAttribute('position', new BufferAttribute(new Float32Array([.002, 0, 0, .008, -1, 0, .008, 1, 0]), 3));
    hairGeometry.userData.materialS = new Float64Array([0, .1, .2]);
    const hair = new Mesh(hairGeometry, new MeshBasicMaterial({ side: DoubleSide }));
    hair.userData.strandId = 'A'; hair.updateMatrixWorld(true);
    const headGeometry = new BufferGeometry();
    headGeometry.setAttribute('position', new BufferAttribute(new Float32Array([
      -1, -1, .5, .003, -1, .5, .003, 1, .5,
      -1, -1, .5, .003, 1, .5, -1, 1, .5,
    ]), 3));
    const head = new Mesh(headGeometry, new MeshBasicMaterial({ side: DoubleSide })); head.updateMatrixWorld(true);
    const camera = new PerspectiveCamera(90, 1, .01, 10); camera.position.z = 2; camera.updateMatrixWorld(true);
    const pick = (x: number) => {
      const ndc = new Vector3(x, 0, 0).project(camera), r = new Raycaster();
      r.setFromCamera(new Vector2(ndc.x, ndc.y), camera);
      return visibleSurfaceHit(r, [hair], head);
    };
    expect(pick(.0020001).kind).toBe('blocked');
    expect(pick(.005).kind).toBe('hit');
  });
});
