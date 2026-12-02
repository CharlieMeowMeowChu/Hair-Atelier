import type { CurlSegment, GuideStrand, Vec3 } from './hair-core';
import { effectiveCurlIntervals } from './arc-boundaries';

export interface ArcLengthSample {
  readonly s: number;
  readonly point: Vec3;
  readonly tangent: Vec3;
}

interface LineSegment {
  readonly kind: 'line';
  readonly startS: number;
  readonly endS: number;
  readonly start: Vec3;
  readonly tangent: Vec3;
}

interface HelixSegment {
  readonly kind: 'helix';
  readonly startS: number;
  readonly endS: number;
  readonly start: Vec3;
  /** Exact frame input used at construction; do not reconstruct across basis thresholds. */
  readonly incomingTangent: Vec3;
  readonly axis: Vec3;
  readonly normal: Vec3;
  readonly binormal: Vec3;
  readonly radius: number;
  readonly turnLength: number;
  readonly phase: number;
  readonly direction: -1 | 1;
}

type RestSegment = LineSegment | HelixSegment;

const epsilon = 1e-10;

function add(left: Vec3, right: Vec3): Vec3 {
  return [left[0] + right[0], left[1] + right[1], left[2] + right[2]];
}

function subtract(left: Vec3, right: Vec3): Vec3 {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]];
}

function scale(value: Vec3, scalar: number): Vec3 {
  return [value[0] * scalar, value[1] * scalar, value[2] * scalar];
}

function cross(left: Vec3, right: Vec3): Vec3 {
  return [
    left[1] * right[2] - left[2] * right[1],
    left[2] * right[0] - left[0] * right[2],
    left[0] * right[1] - left[1] * right[0],
  ];
}

function dot(left: Vec3, right: Vec3): number {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}

function length(value: Vec3): number {
  return Math.hypot(value[0], value[1], value[2]);
}

function normalize(value: Vec3, fallback: Vec3): Vec3 {
  const valueLength = length(value);
  return valueLength > epsilon ? scale(value, 1 / valueLength) : fallback;
}

function addMany(...values: readonly Vec3[]): Vec3 {
  return values.reduce<Vec3>((sum, value) => add(sum, value), [0, 0, 0]);
}

function effectiveBaseTangent(strand: GuideStrand): Vec3 {
  const partingOffset = strand.partingOffset ?? [0, 0, 0] as Vec3;
  const sideSweepOffset = strand.sideSweepOffset ?? [0, 0, 0] as Vec3;
  return normalize(addMany(strand.direction, partingOffset, sideSweepOffset), [0, -1, 0]);
}

function orthogonal(tangent: Vec3): Vec3 {
  const reference: Vec3 = Math.abs(tangent[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  return normalize(cross(tangent, reference), [0, 0, 1]);
}

function pointOnLine(segment: LineSegment, s: number): Vec3 {
  return add(segment.start, scale(segment.tangent, s - segment.startS));
}

function helixPoint(segment: HelixSegment, s: number): Vec3 {
  const delta = s - segment.startS;
  const theta = segment.phase + segment.direction * (Math.PI * 2 * delta / segment.turnLength);
  return addMany(
    segment.start,
    scale(segment.axis, delta * Math.sqrt(Math.max(0, 1 - (Math.PI * 2 * segment.radius / segment.turnLength) ** 2))),
    scale(segment.normal, segment.radius * (Math.cos(theta) - Math.cos(segment.phase))),
    scale(segment.binormal, segment.radius * (Math.sin(theta) - Math.sin(segment.phase))),
  );
}

function helixTangent(segment: HelixSegment, s: number): Vec3 {
  const delta = s - segment.startS;
  const theta = segment.phase + segment.direction * (Math.PI * 2 * delta / segment.turnLength);
  const radialSpeed = Math.PI * 2 * segment.radius / segment.turnLength;
  const axisSpeed = Math.sqrt(Math.max(0, 1 - radialSpeed * radialSpeed));
  return normalize(addMany(
    scale(segment.axis, axisSpeed),
    scale(segment.normal, -Math.sin(theta) * radialSpeed * segment.direction),
    scale(segment.binormal, Math.cos(theta) * radialSpeed * segment.direction),
  ), segment.axis);
}

function makeHelix(start: Vec3, startS: number, curl: CurlSegment, incomingTangent: Vec3, frameRoll?: number): HelixSegment {
  const circumference = Math.PI * 2 * curl.radius;
  const turnLength = Math.hypot(circumference, curl.pitch);
  const axisSpeed = curl.pitch / turnLength;
  const radialSpeed = circumference / turnLength;
  const baseQ = orthogonal(incomingTangent);
  // Legacy curls have no orientationMode and retain their original geometry.
  const roll = frameRoll ?? curl.frameRoll ?? (curl.orientationMode === 'phase-v1' ? curl.phase : 0);
  const q = add(scale(baseQ, Math.cos(roll)), scale(cross(incomingTangent, baseQ), Math.sin(roll)));
  const axis = normalize(add(scale(incomingTangent, axisSpeed), scale(q, radialSpeed)), incomingTangent);
  const radialAtStart = normalize(add(scale(incomingTangent, radialSpeed), scale(q, -axisSpeed)), q);
  const radialDerivativeBasis = scale(radialAtStart, curl.direction);
  const radialOffsetBasis = normalize(cross(radialDerivativeBasis, axis), orthogonal(axis));
  const normal = add(scale(radialOffsetBasis, Math.cos(curl.phase)), scale(radialDerivativeBasis, -Math.sin(curl.phase)));
  const binormal = add(scale(radialOffsetBasis, Math.sin(curl.phase)), scale(radialDerivativeBasis, Math.cos(curl.phase)));
  return {
    kind: 'helix', startS, endS: curl.endS, start, incomingTangent, axis, normal, binormal,
    radius: curl.radius, turnLength, phase: curl.phase, direction: curl.direction,
  };
}

function validCurls(strand: GuideStrand): readonly CurlSegment[] {
  return effectiveCurlIntervals(strand).map((entry) => entry.curl);
}

function buildSegments(strand: GuideStrand): readonly RestSegment[] {
  const baseTangent = effectiveBaseTangent(strand);
  // A valid zero-length saved guide still has a fixed root and direction.
  if (strand.maximumLength === 0) return [{ kind: 'line', startS: 0, endS: 0, start: strand.root, tangent: baseTangent }];
  const segments: RestSegment[] = [];
  const curls = validCurls(strand);
  let point = strand.root;
  let tangent = baseTangent;
  let currentS = 0;
  for (const curl of curls) {
    if (curl.startS > currentS) {
      const line: LineSegment = { kind: 'line', startS: currentS, endS: curl.startS, start: point, tangent };
      segments.push(line);
      point = pointOnLine(line, curl.startS);
    }
    const helix = makeHelix(point, curl.startS, curl, tangent);
    segments.push(helix);
    point = helixPoint(helix, curl.endS);
    tangent = helixTangent(helix, curl.endS);
    currentS = curl.endS;
  }
  if (currentS < strand.maximumLength) {
    segments.push({ kind: 'line', startS: currentS, endS: strand.maximumLength, start: point, tangent });
  }
  return segments;
}

/**
 * Derive a local frame within a helix or at its end. The resulting
 * roll is relative to the incoming tangent and can later be transported to a
 * new tangent. Undefined means the frame is numerically too ill-conditioned.
 * This helper does not mutate or serialize any hairstyle.
 */
export function curlContinuationFrame(strand: GuideStrand, splitS: number): { readonly roll: number; readonly tangent: Vec3; readonly point: Vec3 } | undefined {
  if (!Number.isFinite(splitS)) return undefined;
  const segment = buildSegments(strand).find((candidate): candidate is HelixSegment =>
    candidate.kind === 'helix' && splitS > candidate.startS && splitS <= candidate.endS);
  if (!segment) return undefined;
  const tangent = helixTangent(segment, splitS);
  const projected = subtract(segment.axis, scale(tangent, tangent[0] * segment.axis[0] + tangent[1] * segment.axis[1] + tangent[2] * segment.axis[2]));
  const projectedLength = length(projected);
  if (!Number.isFinite(projectedLength) || projectedLength < 1e-8) return undefined;
  const q = scale(projected, 1 / projectedLength);
  const base = orthogonal(tangent);
  const perpendicular = cross(tangent, base);
  return { roll: Math.atan2(dot(q, perpendicular), dot(q, base)), tangent, point: helixPoint(segment, splitS) };
}

/** Original source and destination of a retained curl after an interval edit. */
export interface CurlSuffixReference {
  readonly sourceIndex: number;
  readonly targetIndex: number;
  /** A curl split at the edit boundary has a different incoming local frame. */
  readonly splitFrame?: { readonly roll: number; readonly tangent: Vec3 };
}

/**
 * Transport every retained curl with the same proper rotation. Recomputing
 * each frame independently from a world axis bends the unchanged suffix.
 * Only edit-time metadata changes; old saved strands keep their evaluator.
 */
export function transportCurlSuffix(
  original: GuideStrand,
  edited: GuideStrand,
  boundaryS: number,
  references: readonly CurlSuffixReference[],
): GuideStrand | undefined {
  if (references.length === 0) return edited;
  if (!Number.isFinite(boundaryS) || boundaryS < 0 || boundaryS > original.maximumLength || boundaryS > edited.maximumLength) return undefined;
  const oldSegments = buildSegments(original);
  const newSegments = buildSegments(edited);
  const tangentAt = (segments: readonly RestSegment[], s: number): Vec3 => {
    const segment = segmentAt(segments, s);
    return segment.kind === 'line' ? segment.tangent : helixTangent(segment, s);
  };
  const unit = (value: Vec3): Vec3 | undefined => {
    const magnitude = length(value);
    return Number.isFinite(magnitude) && magnitude > epsilon ? scale(value, 1 / magnitude) : undefined;
  };
  const oldTangent = unit(tangentAt(oldSegments, boundaryS));
  const newTangent = unit(tangentAt(newSegments, boundaryS));
  if (!oldTangent || !newTangent) return undefined;
  const crossProduct = cross(oldTangent, newTangent);
  const sine = length(crossProduct);
  const cosine = Math.max(-1, Math.min(1, dot(oldTangent, newTangent)));
  if (!Number.isFinite(sine) || !Number.isFinite(cosine)) return undefined;
  // Even an effectively zero turn must rebuild rolls: a one-ULP change in a
  // tangent can flip orthogonal() across its world-axis threshold.
  const axis = sine > 1e-14 ? scale(crossProduct, 1 / sine) : orthogonal(oldTangent);
  if (![...axis].every(Number.isFinite)) return undefined;
  const rotate = (value: Vec3): Vec3 => addMany(
    scale(value, cosine), scale(cross(axis, value), sine), scale(axis, dot(axis, value) * (1 - cosine)),
  );

  // Build the mapping once: each effective original curl creates one helix,
  // in material order. Avoid repeated linear searches in long histories.
  const effective = effectiveCurlIntervals(original);
  const helices = oldSegments.filter((segment): segment is HelixSegment => segment.kind === 'helix');
  if (effective.length !== helices.length) return undefined;
  const originalHelices = new Map(effective.map((entry, index) => [entry.index, helices[index]]));
  const effectiveEdited = effectiveCurlIntervals(edited);
  const activeTargets = new Set(effectiveEdited.map((entry) => entry.index));
  const referencesByTarget = new Map(references.map((reference) => [reference.targetIndex, reference]));
  if (referencesByTarget.size !== references.length) return undefined;
  const curls = [...edited.curls];
  // Reproduce the evaluator's actual incoming tangent in material order.
  // Using only R*oldTangent to pick the world-axis basis is unsafe at the
  // orthogonal() 0.9 threshold, where a one-ULP difference switches axes.
  let actualTangent = effectiveBaseTangent(edited);
  let transported = 0;
  for (const entry of effectiveEdited) {
    const reference = referencesByTarget.get(entry.index);
    if (!reference) {
      // No unmapped curl may appear after the changed interval.
      if (entry.curl.startS >= boundaryS) return undefined;
      const preceding = makeHelix([0, 0, 0], entry.curl.startS, entry.curl, actualTangent);
      actualTangent = helixTangent(preceding, entry.curl.endS);
      continue;
    }
    const source = original.curls[reference.sourceIndex];
    const target = curls[reference.targetIndex];
    const helix = originalHelices.get(reference.sourceIndex);
    if (!source || !target || !helix || !activeTargets.has(reference.targetIndex)) return undefined;
    const sourceTangent = reference.splitFrame?.tangent ?? helix.incomingTangent;
    const oldRoll = reference.splitFrame?.roll ?? source.frameRoll ?? (source.orientationMode === 'phase-v1' ? source.phase : 0);
    if (!unit(sourceTangent) || !Number.isFinite(oldRoll)) return undefined;
    const base = orthogonal(sourceTangent);
    const oldQ = add(scale(base, Math.cos(oldRoll)), scale(cross(sourceTangent, base), Math.sin(oldRoll)));
    const rotatedTangent = unit(rotate(sourceTangent));
    const rotatedQ = unit(rotate(oldQ));
    if (!rotatedTangent || !rotatedQ || length(subtract(actualTangent, rotatedTangent)) > 1e-8) return undefined;
    const newBase = orthogonal(actualTangent);
    const newRoll = Math.atan2(dot(rotatedQ, cross(actualTangent, newBase)), dot(rotatedQ, newBase));
    if (!Number.isFinite(newRoll)) return undefined;
    // Keep existing representation if it already yields the transported frame.
    const currentRoll = target.frameRoll ?? (target.orientationMode === 'phase-v1' ? target.phase : 0);
    const delta = newRoll - currentRoll;
    if (!Number.isFinite(currentRoll) || !Number.isFinite(delta)) return undefined;
    if (Math.abs(Math.sin(delta)) > 1e-12 || Math.cos(delta) < 0) curls[reference.targetIndex] = { ...target, frameRoll: newRoll };
    const effectiveCurl = { ...entry.curl, frameRoll: curls[reference.targetIndex].frameRoll };
    const transportedHelix = makeHelix([0, 0, 0], effectiveCurl.startS, effectiveCurl, actualTangent);
    actualTangent = helixTangent(transportedHelix, effectiveCurl.endS);
    transported += 1;
  }
  if (transported !== references.length) return undefined;
  return { ...edited, curls };
}

/** Evaluate an unmodified helix continuation from a previously derived frame. */
export function evaluateCurlContinuation(curl: CurlSegment, frame: { readonly roll: number; readonly tangent: Vec3; readonly point: Vec3 }, splitS: number, s: number): ArcLengthSample {
  const segment = makeHelix(frame.point, splitS, curl, frame.tangent, frame.roll);
  const clamped = Math.max(splitS, Math.min(s, curl.endS));
  return { s: clamped, point: helixPoint(segment, clamped), tangent: helixTangent(segment, clamped) };
}

function clampS(s: number, maximumLength: number): number {
  return Math.max(0, Math.min(Number.isFinite(s) ? s : 0, maximumLength));
}

function segmentAt(segments: readonly RestSegment[], s: number): RestSegment {
  return segments.find((segment) => s <= segment.endS + epsilon) ?? segments.at(-1)!;
}

/**
 * A rest-centerline evaluator where input s is physical material arc length in
 * metres. The line and helix segments are unit-speed, so the renderer never
 * needs to treat a parameter distance as an arc length.
 */
export class ArcLengthSampler {
  private readonly segments: readonly RestSegment[];

  public constructor(private readonly strand: GuideStrand) {
    this.segments = buildSegments(strand);
  }

  public get maximumLength(): number { return this.strand.maximumLength; }

  public positionAtS(s: number): Vec3 {
    const clamped = clampS(s, this.maximumLength);
    const segment = segmentAt(this.segments, clamped);
    return segment.kind === 'line' ? pointOnLine(segment, clamped) : helixPoint(segment, clamped);
  }

  public tangentAtS(s: number): Vec3 {
    const clamped = clampS(s, this.maximumLength);
    const segment = segmentAt(this.segments, clamped);
    return segment.kind === 'line' ? segment.tangent : helixTangent(segment, clamped);
  }

  public sample(startS = 0, endS = this.maximumLength, maximumStepMeters = 0.001): readonly ArcLengthSample[] {
    const start = clampS(startS, this.maximumLength);
    const end = clampS(endS, this.maximumLength);
    if (end <= start) return [{ s: start, point: this.positionAtS(start), tangent: this.tangentAtS(start) }];
    const step = Math.max(0.0001, maximumStepMeters);
    const count = Math.ceil((end - start) / step);
    return Array.from({ length: count + 1 }, (_, index) => {
      const s = index === count ? end : start + index * step;
      return { s, point: this.positionAtS(s), tangent: this.tangentAtS(s) };
    });
  }
}

const samplerCache = new WeakMap<GuideStrand, ArcLengthSampler>();

export function arcLengthSamplerFor(strand: GuideStrand): ArcLengthSampler {
  const cached = samplerCache.get(strand);
  if (cached) return cached;
  const sampler = new ArcLengthSampler(strand);
  samplerCache.set(strand, sampler);
  return sampler;
}

export function restPointAt(strand: GuideStrand, s: number): Vec3 {
  return arcLengthSamplerFor(strand).positionAtS(s);
}

export function restTangentAt(strand: GuideStrand, s: number): Vec3 {
  return arcLengthSamplerFor(strand).tangentAtS(s);
}

export function measuredRestArcLength(strand: GuideStrand, maximumStepMeters = 0.0005): number {
  const samples = arcLengthSamplerFor(strand).sample(0, strand.length, maximumStepMeters);
  return samples.slice(1).reduce((total, sample, index) => total + length(subtract(sample.point, samples[index].point)), 0);
}
