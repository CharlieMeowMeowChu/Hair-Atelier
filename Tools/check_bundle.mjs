import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

// Optional directory supports isolated guard tests; normal builds use dist/assets.
const assetDirectory = process.argv[2] ? resolve(process.argv[2]) : new URL('../dist/assets/', import.meta.url);
const scripts = readdirSync(assetDirectory).filter((name) => name.endsWith('.js'));
if (scripts.length === 0) throw new Error('Production JavaScript bundle is missing');

const bundles = scripts.map((name) => {
  const contents = readFileSync(assetDirectory instanceof URL ? new URL(name, assetDirectory) : resolve(assetDirectory, name));
  return { name, bytes: contents.length, gzipBytes: gzipSync(contents).length };
});
const largest = bundles.reduce((current, candidate) => candidate.gzipBytes > current.gzipBytes ? candidate : current);
const totalBytes = bundles.reduce((sum, bundle) => sum + bundle.bytes, 0);
const totalGzip = bundles.reduce((sum, bundle) => sum + bundle.gzipBytes, 0);
const gzipBudget = 150 * 1024;
const rawBudget = 600 * 1024;
if (bundles.some((bundle) => bundle.gzipBytes > gzipBudget || bundle.bytes > rawBudget) || totalGzip > gzipBudget || totalBytes > rawBudget) {
  throw new Error(`JavaScript bundles total ${totalBytes} B / ${totalGzip} B gzip; largest ${largest.name} ${largest.bytes} B / ${largest.gzipBytes} B gzip; budget ${rawBudget} B / ${gzipBudget} B gzip`);
}
console.log(`Bundle budget passed: ${bundles.length} files, total ${totalBytes} B / ${totalGzip} B gzip; largest ${largest.name} ${largest.bytes} B / ${largest.gzipBytes} B gzip`);
