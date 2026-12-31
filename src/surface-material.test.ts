import { describe, expect, it } from 'vitest';
import { BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, Raycaster, SphereGeometry, Vector2, Vector3 } from 'three';
import { createDemoHairState } from './hair-core';
import { fullHairSamples } from './visible-hair';
import { nearestVisibleHairHit } from './occlusion';
import { buildVisibleRibbon } from './visible-ribbon';
import { materialCoordinateAtSurfaceHit } from './surface-material';
import { visibleSurfaceHit } from './visible-surface-hit';

describe('material coordinate on a visible ribbon triangle', () => {
  it('interpolates the real clipped mesh in a rotated world, including its cut edge', () => {
    const collider = { center: [0, 0, 0] as const, radii: [.22, .2464, .2024] as const, clearance: .018 };
    const samples = [0, .1, .2].map((s) => ({ s, point: [.3, s, 0] as const }));
    const data = buildVisibleRibbon(samples, .15, .006, collider, true);
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(data.positions, 3));
    geometry.setIndex(new BufferAttribute(data.indices, 1));
    const mesh = new Mesh(geometry, new MeshBasicMaterial({ side: DoubleSide }));
    const group = new Group(); group.rotation.set(.2, .3, .1); group.add(mesh); group.updateMatrixWorld(true);
    for (const s of [.025, .075, .125, .15]) {
      const target = mesh.localToWorld(new Vector3(.3, s, 0));
      const origin = mesh.localToWorld(new Vector3(1.3, s, 0));
      const ray = new Raycaster(origin, target.clone().sub(origin).normalize());
      const hit = ray.intersectObject(mesh)[0];
      expect(hit).toBeDefined();
      expect(materialCoordinateAtSurfaceHit(hit, data.materialS)).toBeCloseTo(s, 6);
      expect(materialCoordinateAtSurfaceHit(hit, data.materialS)).toBeLessThanOrEqual(.15);
    }
  });

  it('rejects missing, inconsistent, and non-finite triangle data', () => {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]), 3));
    const mesh = new Mesh(geometry, new MeshBasicMaterial({ side: DoubleSide })); mesh.updateMatrixWorld(true);
    const hit = new Raycaster(new Vector3(0, 0, 1), new Vector3(0, 0, -1)).intersectObject(mesh)[0];
    expect(materialCoordinateAtSurfaceHit(hit, new Float64Array(1))).toBeUndefined();
    expect(materialCoordinateAtSurfaceHit(hit, new Float64Array([0, Number.NaN, 1]))).toBeUndefined();
    expect(materialCoordinateAtSurfaceHit({ ...hit, barycoord: null }, new Float64Array([0, 1, 2]))).toBeUndefined();
    expect(materialCoordinateAtSurfaceHit({ ...hit, barycoord: new Vector3(Number.NaN, 0, 1) }, new Float64Array([0, 1, 2]))).toBeUndefined();
    expect(materialCoordinateAtSurfaceHit({ ...hit, barycoord: new Vector3(-.1, .5, .6) }, new Float64Array([0, 1, 2]))).toBeUndefined();
    expect(materialCoordinateAtSurfaceHit({ ...hit, barycoord: new Vector3(.1, .1, .1) }, new Float64Array([0, 1, 2]))).toBeUndefined();
    expect(materialCoordinateAtSurfaceHit({ ...hit, face: { ...hit.face!, a: 99 } }, new Float64Array([0, 1, 2]))).toBeUndefined();
    const backHit = new Raycaster(new Vector3(0, 0, -1), new Vector3(0, 0, 1)).intersectObject(mesh)[0];
    expect(materialCoordinateAtSurfaceHit(backHit, new Float64Array([0, 1, 2]))).toBeCloseTo(1.25, 10);
  });

  it('maps the previously misidentified default B surface to its actual material position', () => {
    const collider = { center: [0, 0, 0] as const, radii: [.22, .2464, .2024] as const, clearance: .018 };
    const meshes = createDemoHairState().strands.map((strand) => {
      const data = buildVisibleRibbon(fullHairSamples(strand, collider), strand.length, .006, collider, true);
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(data.positions, 3));
      geometry.setIndex(new BufferAttribute(data.indices, 1));
      geometry.userData.materialS = data.materialS;
      const mesh = new Mesh(geometry, new MeshBasicMaterial({ side: DoubleSide }));
      mesh.userData = { id: strand.id, strandId: strand.id, materialS: data.materialS };
      mesh.updateMatrixWorld(true);
      return mesh;
    });
    const head = new Group();
    const skull = new Mesh(new SphereGeometry(.22, 32, 24), new MeshBasicMaterial());
    skull.scale.set(1, 1.12, .92); head.add(skull);
    for (const side of [-1, 1]) {
      const ear = new Mesh(new SphereGeometry(.045, 16, 12), new MeshBasicMaterial());
      ear.scale.set(.62, 1, .5); ear.position.set(side * .218, .025, 0); head.add(ear);
    }
    head.updateMatrixWorld(true);
    const camera = new PerspectiveCamera(35, 400 / 460, .01, 10);
    camera.position.set(0, .05, 1.35); camera.lookAt(0, .05, 0); camera.updateMatrixWorld(true);
    const point = new Vector3(-.04252772349864244, .24054181352257728, .03979906663298607).project(camera);
    const ray = new Raycaster(); ray.setFromCamera(new Vector2(point.x, point.y), camera);
    const hit = nearestVisibleHairHit(ray.intersectObjects(meshes), camera.position, head);
    expect(hit).toBeDefined();
    expect(hit!.object.userData.id).toBe('B');
    expect(materialCoordinateAtSurfaceHit(hit!, hit!.object.userData.materialS)).toBeCloseTo(.0165, 5);
    const direct = visibleSurfaceHit(ray, meshes, head);
    expect(direct.kind).toBe('hit');
    if (direct.kind === 'hit') {
      expect(direct.strandId).toBe('B');
      expect(direct.s).toBeCloseTo(.0165, 5);
    }
  });
});
