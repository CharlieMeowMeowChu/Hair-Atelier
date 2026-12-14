// REJECTED EXPERIMENT. This script is not imported by the game.
import { make as makePath, prefix, pair, safeRibbon } from './experimental-transport-metrics';
import { createDemoHairState, HairEditor, pointAt, parseEditorHistory, type GuideStrand } from '../src/hair-core';
const requested = Number(process.argv[2] ?? '1');
if (requested !== 0.5 && requested !== 1) throw new Error('Use transport fraction 0.5 or 1');
const fraction: 0.5 | 1 = requested;
const make = (strand: GuideStrand, fine: boolean) => makePath(strand, fine, fraction);
const fixedUi = process.argv.includes('--ui-params');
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
        const firstCurl = { startS: firstStart, endS: firstEnd, radius: fixedUi ? .025 : .005 + random() * .025, pitch: fixedUi ? .08 : .005 + random() * .08, phase: fixedUi ? .3 : random() * Math.PI * 2, direction: random() < .5 ? -1 as const : 1 as const };
        if (!ed.curlRange(id, firstCurl).changed)
            throw Error('initial curl');
        const before = get(), start = .001 + random() * .11, end = Math.min(.26, start + .02 + random() * .09), params = { startS: start, endS: end, radius: fixedUi ? .025 : .005 + random() * .025, pitch: fixedUi ? .08 : .005 + random() * .08, phase: fixedUi ? .3 : random() * Math.PI * 2, direction: random() < .5 ? -1 as const : 1 as const };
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
console.log(JSON.stringify({ modes: ['current', `transport-${fraction}`], fixedUi, seed: '0x6c4d289', existingRecurl: stats, suffixWorse, maxSuffixRegression, worstRegression,
    prefixWorse, maxPrefixRegression, worstPrefixRegression, maxRestSuffixChange }));
const terminalStats = [0, 1].map(() => ({ cases: 0, maxCutPrefixMm: 0, maxGrowPrefixMm: 0, headInside: 0, historyMismatch: 0 }));
for (const id of ['A', 'B', 'C', 'D'])
    for (let i = 0; i < 20; i++) {
        const ed = new HairEditor(createDemoHairState()), get = () => ed.exportState().strands.find(s => s.id === id)!;
        const curl = { startS: .02 + random() * .1, endS: .3, radius: fixedUi ? .025 : .005 + random() * .025, pitch: fixedUi ? .08 : .005 + random() * .08, phase: fixedUi ? .3 : random() * Math.PI * 2, direction: random() < .5 ? -1 as const : 1 as const };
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
console.log(JSON.stringify({ modes: ['current', `transport-${fraction}`], fixedUi, terminalGrow: terminalStats }));
