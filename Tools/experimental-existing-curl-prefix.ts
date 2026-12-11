// Isolated numerical probe. Not imported by the application and not device acceptance.
import { Triangle, Vector3 } from 'three';
import { createDemoHairState, HairEditor, pointAt, parseEditorHistory, type GuideStrand } from '../src/hair-core';
import { fullHairSamples, fullHairGridSegments } from '../src/visible-hair';
import { terminalRecordedCurlIndex } from '../src/arc-boundaries';
import { curlContinuationFrame } from '../src/arc-length';
import { baseGridStepMeters, gridCoordinates } from '../src/curl-sampling-grid';
import { constrainHairSamples, type HairCollisionSample } from '../src/head-collision';
import { buildVisibleRibbon } from '../src/visible-ribbon';
const head = { center: [0, 0, 0] as const, radii: [.22, .2464, .2024] as const, clearance: .018 };
function make(strand: GuideStrand, fine: boolean): HairCollisionSample[] {
    if (!fine)
        return fullHairSamples(strand, head);
    const segments = fullHairGridSegments(strand.maximumLength), horizon = segments * baseGridStepMeters, index = terminalRecordedCurlIndex(strand);
    let curls = strand.curls;
    if (index !== undefined && index === curls.length - 1)
        curls = curls.map((c, i) => i === index ? { ...c, endS: horizon } : c);
    else if (index !== undefined) {
        const frame = curlContinuationFrame(strand, strand.maximumLength);
        if (frame)
            curls = [...curls, { ...curls[index], startS: strand.maximumLength, endS: horizon, frameRoll: frame.roll }];
    }
    const full = { ...strand, curls, length: horizon, maximumLength: horizon }, coords = gridCoordinates(full, segments);
    for (let i = 1; i <= 24; i++)
        coords.push(i * .00125);
    coords.sort((a, b) => a - b);
    const unique = coords.filter((s, i) => i === 0 || s - coords[i - 1] > Number.EPSILON * Math.max(1, Math.abs(s)));
    return constrainHairSamples(unique.map(s => ({ s, point: pointAt(full, s) })), head);
}
function at(path: readonly HairCollisionSample[], s: number): number[] {
  const index = path.findIndex((point) => point.s >= s - 1e-14);
  if (index < 0) throw new Error(`Point missing at ${s}`);
  if (index === 0) return [...path[0].point];
  const a = path[index - 1], b = path[index], t = (s - a.s) / (b.s - a.s);
  return a.point.map((value, axis) => value + (b.point[axis] - value) * t);
}

// Difference is piecewise linear; its maximum norm occurs at a knot.
function prefix(before: HairCollisionSample[], after: HairCollisionSample[], end: number): number {
  const knots = [...new Set([0, end, ...before.map((p) => p.s).filter((s) => s < end),
    ...after.map((p) => p.s).filter((s) => s < end)])];
  return Math.max(...knots.map((s) => {
    const a = at(before, s), b = at(after, s);
    return Math.hypot(...a.map((value, axis) => value - b[axis]));
  })) * 1000;
}

// Twenty-one material points; pair distances ignore rigid translation and rotation.
function pair(before: HairCollisionSample[], after: HairCollisionSample[], start: number, end: number): number {
  const a: number[][] = [], b: number[][] = [];
  for (let i = 0; i <= 20; i += 1) {
    const s = start + (end - start) * i / 20;
    a.push(at(before, s));
    b.push(at(after, s));
  }
  let delta = 0;
  for (let i = 0; i < a.length; i += 1) for (let j = 0; j < i; j += 1) {
    const x = Math.hypot(...a[i].map((value, axis) => value - a[j][axis]));
    const y = Math.hypot(...b[i].map((value, axis) => value - b[j][axis]));
    delta = Math.max(delta, Math.abs(x - y));
  }
  return delta * 1000;
}

function safeRibbon(samples: HairCollisionSample[], length: number): { min: number; triangles: number } {
  const mesh = buildVisibleRibbon(samples, length, .006, head);
  let min = Infinity;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const vertex = (n: number) => new Vector3().fromArray(mesh.positions, mesh.indices[i + n] * 3).divide(new Vector3(...head.radii));
    const triangle = new Triangle(vertex(0), vertex(1), vertex(2));
    const distance = triangle.closestPointToPoint(new Vector3(), new Vector3()).length();
    if (!Number.isFinite(distance)) throw new Error('Non-finite ribbon triangle');
    min = Math.min(min, distance);
  }
  return { min, triangles: mesh.indices.length / 3 };
}
let seed = 0x6c4d289;
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
type Stats = {
    cases: number;
    prefixOver: number;
    maxPrefix: number;
    worstPrefix: unknown;
    maxSuffixPair: number;
    worstSuffix: unknown;
    headInside: number;
    missingSurface: number;
    maxCutDiff: number;
    maxGrowDiff: number;
    historyMismatch: number;
};
let suffixWorse = 0, maxSuffixRegression = 0, worstRegression: unknown = null, maxRestSuffixChange = 0;
let prefixWorse = 0, maxPrefixRegression = 0, worstPrefixRegression: unknown = null;
const stats: Stats[] = [0, 1].map(() => ({ cases: 0, prefixOver: 0, maxPrefix: 0, worstPrefix: null, maxSuffixPair: 0, worstSuffix: null, headInside: 0, missingSurface: 0, maxCutDiff: 0, maxGrowDiff: 0, historyMismatch: 0 }));
for (const id of ['A', 'B', 'C', 'D'])
    for (let i = 0; i < 50; i++) {
        const ed = new HairEditor(createDemoHairState()), get = () => ed.exportState().strands.find(s => s.id === id)!;
        const firstStart = .04 + random() * .025, firstEnd = .22 + random() * .06;
        const firstCurl = { startS: firstStart, endS: firstEnd, radius: .005 + random() * .025, pitch: .005 + random() * .08, phase: random() * Math.PI * 2, direction: random() < .5 ? -1 as const : 1 as const };
        if (!ed.curlRange(id, firstCurl).changed)
            throw Error('initial curl');
        const before = get(), start = .001 + random() * .11, end = Math.min(.26, start + .02 + random() * .09), params = { startS: start, endS: end, radius: .005 + random() * .025, pitch: .005 + random() * .08, phase: random() * Math.PI * 2, direction: random() < .5 ? -1 as const : 1 as const };
        if (!ed.curlRange(id, params).changed)
            throw Error('recurl');
        const after = get();
        const suffixValues: number[] = [], prefixValues: number[] = [];
        for (let mode = 0; mode < 2; mode++) {
            const a = make(before, !!mode), b = make(after, !!mode), s = stats[mode];
            s.cases++;
            const d = prefix(a, b, start);
            prefixValues.push(d);
            if (d > .5)
                s.prefixOver++;
            if (d > s.maxPrefix) {
                s.maxPrefix = d;
                s.worstPrefix = { id, i, firstCurl, recurl: params };
            }
            const suffix = pair(a, b, end, .3);
            suffixValues.push(suffix);
            if (suffix > s.maxSuffixPair) {
                s.maxSuffixPair = suffix;
                s.worstSuffix = { id, i, firstCurl, recurl: params };
            }
            const rb = safeRibbon(b, after.length);
            if (rb.min < 1 - 1e-6)
                s.headInside++;
            if (!rb.triangles)
                s.missingSurface++;
        }
        const prefixDiff = prefixValues[1] - prefixValues[0];
        if (prefixDiff > 1e-6) prefixWorse += 1;
        if (prefixDiff > maxPrefixRegression) {
            maxPrefixRegression = prefixDiff;
            worstPrefixRegression = { id, i, firstCurl, recurl: params, old: prefixValues[0], candidate: prefixValues[1] };
        }
        const diff = suffixValues[1] - suffixValues[0];
        if (diff > 1e-6)
            suffixWorse++;
        if (diff > maxSuffixRegression) {
            maxSuffixRegression = diff;
            worstRegression = { id, i, firstCurl, recurl: params, old: suffixValues[0], candidate: suffixValues[1] };
        }
        const restA: number[][] = [], restB: number[][] = [];
        for (let j = 0; j <= 20; j++) {
            const z = end + (.3 - end) * j / 20;
            restA.push([...pointAt(before, z)]);
            restB.push([...pointAt(after, z)]);
        }
        for (let j = 0; j < restA.length; j++)
            for (let k = 0; k < j; k++) {
                const x = Math.hypot(...restA[j].map((v, t) => v - restA[k][t])), y = Math.hypot(...restB[j].map((v, t) => v - restB[k][t]));
                maxRestSuffixChange = Math.max(maxRestSuffixChange, Math.abs(x - y) * 1000);
            }
        const cut = .02 + random() * .25;
        if (!ed.cutAt(id, cut).changed)
            throw Error('cut');
        const cutStrand = get();
        for (let mode = 0; mode < 2; mode++) {
            const a = make(after, !!mode), b = make(cutStrand, !!mode);
            stats[mode].maxCutDiff = Math.max(stats[mode].maxCutDiff, prefix(a, b, cut));
        }
        if (!ed.growBy(id, .06).changed)
            throw Error('grow');
        const grown = get();
        for (let mode = 0; mode < 2; mode++) {
            const a = make(after, !!mode), b = make(grown, !!mode);
            stats[mode].maxGrowDiff = Math.max(stats[mode].maxGrowDiff, prefix(a, b, Math.min(grown.length, .3)));
        }
        const serial = JSON.stringify(ed.exportHistory());
        const parsed = parseEditorHistory(serial);
        if (!parsed)
            throw Error('parse');
        const history = new HairEditor(parsed.current, parsed);
        if (JSON.stringify(history.exportHistory()) !== serial)
            for (const s of stats)
                s.historyMismatch++;
    }
console.log(JSON.stringify({ seed: '0x6c4d289', existingRecurl: stats, suffixWorse, maxSuffixRegression, worstRegression,
    prefixWorse, maxPrefixRegression, worstPrefixRegression, maxRestSuffixChange }));
const terminalStats = [0, 1].map(() => ({ cases: 0, maxCutPrefixMm: 0, maxGrowPrefixMm: 0, headInside: 0, historyMismatch: 0 }));
for (const id of ['A', 'B', 'C', 'D'])
    for (let i = 0; i < 20; i++) {
        const ed = new HairEditor(createDemoHairState()), get = () => ed.exportState().strands.find(s => s.id === id)!;
        const curl = { startS: .02 + random() * .1, endS: .3, radius: .005 + random() * .025, pitch: .005 + random() * .08, phase: random() * Math.PI * 2, direction: random() < .5 ? -1 as const : 1 as const };
        if (!ed.curlRange(id, curl).changed)
            throw Error('terminal curl');
        const original = get(), cut = .10 + random() * .10;
        if (!ed.cutAt(id, cut).changed)
            throw Error('terminal cut');
        const clipped = get();
        if (!ed.growBy(id, .25).changed)
            throw Error('terminal grow');
        const grown = get();
        for (let mode = 0; mode < 2; mode++) {
            const a = make(original, !!mode), b = make(clipped, !!mode), c = make(grown, !!mode), s = terminalStats[mode];
            s.cases++;
            s.maxCutPrefixMm = Math.max(s.maxCutPrefixMm, prefix(a, b, cut));
            s.maxGrowPrefixMm = Math.max(s.maxGrowPrefixMm, prefix(a, c, .3));
            if (safeRibbon(c, grown.length).min < 1 - 1e-6)
                s.headInside++;
            const text = JSON.stringify(ed.exportHistory()), history = parseEditorHistory(text);
            if (!history || JSON.stringify(new HairEditor(history.current, history).exportHistory()) !== text)
                s.historyMismatch++;
        }
    }
console.log(JSON.stringify({ terminalGrow: terminalStats }));
