import { describe, expect, it } from 'vitest';
import { coalescedSweepPoints } from './coalesced-sweep';

const sample = (x: number, y: number, pointerId = 4) => ({ pointerId, clientX: x, clientY: y });

describe('coalesced scissors sweep points', () => {
  it('preserves a curved path in order and appends the dispatched endpoint', () => {
    const event = { ...sample(100, 0), getCoalescedEvents: () => [sample(0, 0), sample(50, 50)] };
    expect(coalescedSweepPoints(event)).toEqual([{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 0 }]);
  });

  it('removes only adjacent duplicates, retaining a return along the same path', () => {
    const event = { ...sample(0, 0), getCoalescedEvents: () => [sample(0, 0), sample(50, 50), sample(50, 50), sample(0, 0)] };
    expect(coalescedSweepPoints(event)).toEqual([{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 0 }]);
  });

  it('keeps the original endpoint when the API is absent, empty, or throws', () => {
    for (const extra of [{}, { getCoalescedEvents: () => [] }, { getCoalescedEvents: () => { throw new Error('unavailable'); } }]) {
      expect(coalescedSweepPoints({ ...sample(8, 9), ...extra })).toEqual([{ x: 8, y: 9 }]);
    }
  });

  it('ignores foreign and invalid samples while preserving a valid endpoint', () => {
    const event = { ...sample(8, 9), getCoalescedEvents: () => [sample(1, 2, 9), sample(NaN, 3), sample(4, 5)] };
    expect(coalescedSweepPoints(event)).toEqual([{ x: 4, y: 5 }, { x: 8, y: 9 }]);
    expect(coalescedSweepPoints(sample(NaN, 0))).toEqual([]);
  });
});
