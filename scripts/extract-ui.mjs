#!/usr/bin/env node
/**
 * Extract the inline <script type="module"> from public/*.html into
 * ui-src/*.js (rewriting the esm.sh CDN import to the local package), and
 * leave a src= reference behind so scripts/build-ui.mjs can inline the bundle.
 *
 * Run once when restructuring; thereafter edit ui-src/* and run build-ui.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = ['permission-app.html', 'task-app.html'];

for (const file of files) {
  const pub = path.join(root, 'public', file);
  const html = fs.readFileSync(pub, 'utf8');
  const m = html.match(/<script type="module">([\s\S]*?)<\/script>/);
  if (!m) {
    console.log(`skip ${file}: no inline module script`);
    continue;
  }
  let js = m[1];
  js = js.replace(
    /from\s+['"]https:\/\/esm\.sh\/@modelcontextprotocol\/ext-apps[^'"]*['"]/g,
    "from '@modelcontextprotocol/ext-apps'"
  );
  const base = file.replace(/\.html$/, '');
  fs.mkdirSync(path.join(root, 'ui-src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'ui-src', `${base}.js`), js.trimStart());
  const template = html.replace(
    /<script type="module">[\s\S]*?<\/script>/,
    `<script type="module" src="./${base}.js"></script>`
  );
  fs.writeFileSync(path.join(root, 'ui-src', `${base}.html`), template);
  console.log(`extracted ${file} -> ui-src/${base}.js (${js.length} chars)`);
}
