// Bundle a TS test with esbuild and run it in node: `node tests/run.mjs <name> [args...]`.
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const name = process.argv[2] || 'sim';
const out = join(tmpdir(), `mudride-test-${name}.mjs`);
await build({ entryPoints: [`tests/${name}.ts`], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'warning' });
await import(pathToFileURL(out).href);
