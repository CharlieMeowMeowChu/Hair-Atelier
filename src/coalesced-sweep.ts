import type { ScreenPoint } from './sweep-sampling';

interface MoveSample {
  readonly pointerId: number;
  readonly clientX: number;
  readonly clientY: number;
}

export interface SweepPointerMove extends MoveSample {
  getCoalescedEvents?: () => readonly MoveSample[];
}

/** Preserve browser ordering and the dispatched endpoint without losing turns. */
export function coalescedSweepPoints(event: SweepPointerMove): readonly ScreenPoint[] {
  const terminal = { x: event.clientX, y: event.clientY };
  const fallback = (): readonly ScreenPoint[] => Number.isFinite(terminal.x) && Number.isFinite(terminal.y) ? [terminal] : [];
  if (!Number.isFinite(terminal.x) || !Number.isFinite(terminal.y)) return fallback();
  try {
    const samples = event.getCoalescedEvents?.();
    if (!samples) return fallback();
    const points: ScreenPoint[] = [];
    for (const sample of samples) {
      if (sample.pointerId !== event.pointerId || !Number.isFinite(sample.clientX) || !Number.isFinite(sample.clientY)) continue;
      const previous = points.at(-1);
      if (!previous || previous.x !== sample.clientX || previous.y !== sample.clientY) {
        points.push({ x: sample.clientX, y: sample.clientY });
      }
    }
    const last = points.at(-1);
    if (!last || last.x !== terminal.x || last.y !== terminal.y) points.push(terminal);
    return points;
  } catch {
    return fallback();
  }
}
