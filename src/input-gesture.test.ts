import { describe, expect, it } from 'vitest';
import { curlDirectionFromDrag, dragActivationDistancePx, hasExceededDragThreshold } from './input-gesture';

describe('tool drag activation', () => {
  it('ignores movement shorter than the shared touch safety threshold', () => {
    expect(hasExceededDragThreshold({ x: 10, y: 10 }, { x: 15.9, y: 10 })).toBe(false);
  });

  it('activates at the shared threshold in any direction', () => {
    expect(hasExceededDragThreshold({ x: 0, y: 0 }, { x: dragActivationDistancePx, y: 0 })).toBe(true);
    expect(hasExceededDragThreshold({ x: 0, y: 0 }, { x: 0, y: -dragActivationDistancePx })).toBe(true);
  });
});

describe('curl direction', () => {
  it('requires a net horizontal displacement of at least the shared threshold', () => {
    expect(curlDirectionFromDrag(100, 100)).toBeUndefined();
    expect(curlDirectionFromDrag(100, 105.9)).toBeUndefined();
    expect(curlDirectionFromDrag(100, 94.1)).toBeUndefined();
    expect(curlDirectionFromDrag(100, 106)).toBe(1);
    expect(curlDirectionFromDrag(100, 94)).toBe(-1);
  });

  it('does not choose a direction for non-finite coordinates', () => {
    expect(curlDirectionFromDrag(Number.NaN, 100)).toBeUndefined();
    expect(curlDirectionFromDrag(100, Number.NaN)).toBeUndefined();
    expect(curlDirectionFromDrag(100, Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(curlDirectionFromDrag(Number.NEGATIVE_INFINITY, 100)).toBeUndefined();
    expect(curlDirectionFromDrag(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)).toBeUndefined();
  });
});
