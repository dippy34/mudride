// Bundle a TS test with esbuild and run it in node.
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
const name = process.argv[2] || 'sim';
const out = `/tmp/claude-0/s/047444166584/scratchpad/${name}.mjs`;
await build({ entryPoints: [`tests/${name}.ts`], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'warning' });
await import(pathToFileURL(out).href);
