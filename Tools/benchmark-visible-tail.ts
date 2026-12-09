// Local Node diagnostic, not a device-performance or acceptance benchmark.
import { createDemoHairState } from '../src/hair-core';
import { canRenderSnapshot } from '../src/runtime-budget';
import { fullHairSamples } from '../src/visible-hair';
import { buildVisibleRibbon } from '../src/visible-ribbon';

declare const process: { readonly argv: readonly string[]; resourceUsage(): { maxRSS: number } };

async function main(): Promise<void> {
  const recordedLength = Number(process.argv[2] ?? '100');
  if (!Number.isFinite(recordedLength) || recordedLength < 0.4) throw new Error('Recorded length must be at least 0.4 m');
  const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };
  const base = createDemoHairState();
  const strand = { ...base.strands[2], root: [0, 0.5, 0] as const, direction: [0, 1, 0] as const, length: 0.4, maximumLength: recordedLength, curls: [] };
  if (!canRenderSnapshot({ ...base, strands: [strand] })) throw new Error('Fixture exceeds the existing resource guard');
  const start = performance.now();
  const samples = fullHairSamples(strand, head);
  const sampledAt = performance.now();
  const mesh = buildVisibleRibbon(samples, strand.length, 0.006, head);
  const builtAt = performance.now();
  const bytes = new Uint8Array(mesh.positions.byteLength + mesh.indices.byteLength);
  bytes.set(new Uint8Array(mesh.positions.buffer), 0);
  bytes.set(new Uint8Array(mesh.indices.buffer), mesh.positions.byteLength);
  const checksum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((value) => value.toString(16).padStart(2, '0')).join('');
  console.log(JSON.stringify({ recordedLength, visibleLength: strand.length, samples: samples.length,
    vertices: mesh.positions.length / 3, triangles: mesh.indices.length / 3,
    sampleMs: sampledAt - start, meshMs: builtAt - sampledAt, maxRssKiB: process.resourceUsage().maxRSS, checksum }));
}
void main();
