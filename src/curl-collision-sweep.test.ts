import { expect, it } from 'vitest';
import { Line3, Triangle, Vector3 } from 'three';
import { createDemoHairState, HairEditor } from './hair-core';
import { fullHairSamples } from './visible-hair';
import { buildVisibleRibbon } from './visible-ribbon';

const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };

it('keeps demo hair ribbons outside the head through varied curls, cuts and regrowth', () => {
  // Fixed seed, UI curl settings and demo guides only. This is a deterministic
  // regression sample, not a proof for all hair, devices or curl parameters.
  let seed = 532193;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const origin = new Vector3();
  const target = new Vector3();
  let checkedRibbons = 0;
  function check(editor: HairEditor, id: string): void {
    const historyBefore = JSON.stringify(editor.exportHistory());
    const strand = editor.exportState().strands.find((item) => item.id === id)!;
    // An unsafe route throws and would hide the hair in the app; fail the test.
    const mesh = buildVisibleRibbon(fullHairSamples(strand, head), strand.length, 0.006, head);
    expect(mesh.indices.length).toBeGreaterThan(0);
    const point = (index: number) => new Vector3(
      mesh.positions[index * 3] / head.radii[0],
      mesh.positions[index * 3 + 1] / head.radii[1],
      mesh.positions[index * 3 + 2] / head.radii[2],
    );
    for (let index = 0; index < mesh.indices.length; index += 3) {
      const triangle = new Triangle(point(mesh.indices[index]), point(mesh.indices[index + 1]), point(mesh.indices[index + 2]));
      // Testing only vertices misses edges or triangle interiors crossing the head.
      const distance = triangle.getArea() > 1e-14
        ? triangle.closestPointToPoint(origin, target).length()
        : Math.min(...[[triangle.a, triangle.b], [triangle.b, triangle.c], [triangle.c, triangle.a]].map(([a, b]) =>
          a.distanceToSquared(b) < 1e-22 ? a.length() : new Line3(a, b).closestPointToPoint(origin, true, target).length()));
      expect(Number.isFinite(distance) && distance >= 1 - 1e-6).toBe(true);
    }
    expect(JSON.stringify(editor.exportHistory())).toBe(historyBefore);
    checkedRibbons += 1;
  }
  for (let index = 0; index < 240; index += 1) {
    const editor = new HairEditor(createDemoHairState());
    const id = ['A', 'B', 'C', 'D'][index % 4];
    const length = editor.exportState().strands.find((item) => item.id === id)!.length;
    const startS = 0.006 + random() * (length - 0.065);
    const endS = Math.min(length, startS + (random() < 0.5 ? 0.05 : length - startS));
    expect(editor.curlRange(id, { startS, endS, radius: 0.025, pitch: 0.08, phase: 0.3, direction: random() < 0.5 ? -1 : 1 }).changed).toBe(true);
    check(editor, id);
    expect(editor.cutAt(id, 0.01 + random() * (length - 0.011)).changed).toBe(true);
    check(editor, id);
    expect(editor.growBy(id, 0.05).changed).toBe(true);
    check(editor, id);
  }
  expect(checkedRibbons).toBe(720);
});
