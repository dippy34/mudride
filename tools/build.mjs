#!/usr/bin/env node
// ---------------------------------------------------------------------------
// MUDRIDE build — flattens the ES modules and the stylesheet into one
// self-contained index.html that runs from file:// with no server.
//
//   node tools/build.mjs [outfile]
//
// Every module here uses only `import { a, b } from './rel.js'` and
// `export const|function|class`, so a topological concatenation with the
// `export ` keyword stripped is exact. The script verifies that assumption
// and refuses to emit a bundle if anything in the tree breaks it.
// ---------------------------------------------------------------------------
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = resolve(ROOT, 'src/main.js');
const OUT = resolve(ROOT, process.argv[2] || 'dist/mudride.html');

const IMPORT_RE = /^\s*import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]\s*;?\s*$/gm;
const BAD_RE = /^\s*(import\s+(?!\{)|export\s+(default|\*|\{))/m;

const seen = new Map();
const order = [];
const owners = new Map();   // exported name -> module that defines it

function load(file) {
  if (seen.has(file)) return seen.get(file);
  let src;
  try { src = readFileSync(file, 'utf8'); }
  catch { throw new Error(`cannot read ${relative(ROOT, file)}`); }
  const rec = { file, src, deps: [] };
  seen.set(file, rec);

  const bad = src.match(BAD_RE);
  if (bad) throw new Error(`${relative(ROOT, file)}: unsupported module syntax "${bad[0].trim()}" — the bundler only handles named imports/exports`);

  for (const m of src.matchAll(IMPORT_RE)) {
    const spec = m[2];
    if (!spec.startsWith('.')) throw new Error(`${relative(ROOT, file)}: bare import "${spec}" — this project has no dependencies`);
    const dep = resolve(dirname(file), spec);
    rec.deps.push(dep);
    load(dep);
  }
  // record what it exports so we can catch collisions
  for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm)) {
    const name = m[1];
    if (owners.has(name) && owners.get(name) !== file) {
      throw new Error(`name collision: "${name}" is exported by both ${relative(ROOT, owners.get(name))} and ${relative(ROOT, file)}`);
    }
    owners.set(name, file);
  }
  return rec;
}

function emit(file, stack = new Set()) {
  if (order.includes(file)) return;
  if (stack.has(file)) return;           // cycle: hoisting covers fn/class decls
  stack.add(file);
  for (const d of seen.get(file).deps) emit(d, stack);
  stack.delete(file);
  order.push(file);
}

load(ENTRY);
emit(ENTRY);

const chunks = order.map((f) => {
  const rec = seen.get(f);
  const body = rec.src
    .replace(IMPORT_RE, '')
    .replace(/^export\s+/gm, '')
    .trimEnd();
  return `// ===== ${relative(ROOT, f)} ${'='.repeat(Math.max(2, 62 - relative(ROOT, f).length))}\n${body}\n`;
});

const css = readFileSync(resolve(ROOT, 'src/game/ui.css'), 'utf8');
const html = readFileSync(resolve(ROOT, 'index.html'), 'utf8');

const page = html
  .replace(/<link rel="stylesheet"[^>]*>/, `<style>\n${css}\n</style>`)
  .replace(/<script type="module" src="[^"]*"><\/script>/,
    `<script type="module">\n"use strict";\n${chunks.join('\n')}\n</script>`);

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, page);

const kb = (n) => (n / 1024).toFixed(1) + ' KB';
console.log(`modules : ${order.length}`);
console.log(`exports : ${owners.size}`);
console.log(`js      : ${kb(chunks.join('').length)}`);
console.log(`css     : ${kb(css.length)}`);
console.log(`bundle  : ${kb(page.length)}  ->  ${relative(ROOT, OUT)}`);
