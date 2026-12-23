import { describe, expect, it } from 'vitest';
import { Triangle, Vector3 } from 'three';
import { tagBridge } from './experimental-seam-material';

describe('experimental seam material identity', () => {
  it('keeps different material coordinates for coincident old and new vertices', () => {
    const oldA = new Vector3(0, 0, 0), oldB = new Vector3(1, 0, 0);
    const newA = new Vector3(0, 0, 0), newB = new Vector3(0, 1, 0);
    const faces = [new Triangle(oldA, oldB, newB), new Triangle(oldA, newB, newA)];
    expect(tagBridge(faces, [oldA, oldB], [newA, newB], .1, .2).map((face) => face.map((vertex) => vertex.s)))
      .toEqual([[.1, .1, .2], [.1, .2, .2]]);
  });

  it('preserves source identity on non-degenerate bridge faces with coincident boundaries', () => {
    const old = [[.01969572, .25545854, .35624438], [.91443774, .71271147, .29910573], [.20075512, .15183541, .07215992]]
      .map(([x, y, z]) => new Vector3(x, y, z));
    const next = [[.91443774, .71271147, .29910573], [.22206855, .89362826, .81497036], [.77206302, .42615884, .28476047]]
      .map(([x, y, z]) => new Vector3(x, y, z));
    const faces = [new Triangle(old[0], next[0], next[1]), new Triangle(old[0], next[2], next[0]),
      new Triangle(old[0], old[2], next[2]), new Triangle(old[2], old[1], next[2])];
    expect(faces.every((face) => face.getArea() > 0)).toBe(true);
    expect(tagBridge(faces, old, next, .1, .2).map((face) => face.map((vertex) => vertex.s)))
      .toEqual([[.1, .2, .2], [.1, .2, .2], [.1, .1, .2], [.1, .1, .2]]);
  });

  it('rejects shared identity or an unrecognised copied vertex instead of guessing', () => {
    const shared = new Vector3(), oldB = new Vector3(1, 0, 0), newB = new Vector3(0, 1, 0);
    const face = new Triangle(shared, oldB, newB);
    expect(() => tagBridge([face], [shared, oldB], [shared, newB], .1, .2)).toThrow('ambiguous');
    const newA = new Vector3();
    expect(() => tagBridge([new Triangle(shared.clone(), oldB, newB)], [shared, oldB], [newA, newB], .1, .2))
      .toThrow('no material identity');
  });
});
