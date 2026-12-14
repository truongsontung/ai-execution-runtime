#!/usr/bin/env node
/**
 * Build the MCP App views as single-file HTML:
 *   ui-src/<name>.html + ui-src/<name>.js  ->  public/<name>.html
 *
 * The JS is bundled with esbuild (fully inlined, no CDN) and escaped so it can
 * live inside an inline <script type="module"> block. This follows the
 * official MCP Apps pattern (vite-plugin-singlefile / esbuild inline) and
 * removes any dependency on esm.sh being reachable from the host's widget CSP.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const views = ['permission-app.html', 'task-app.html'];

// zod ships 40 locale files (~200KB source) that are only used for error
// message translation. The widget never renders non-English validation
// messages, and hosts reject oversized resource payloads, so keep English only.
const slimZodLocales = {
  name: 'slim-zod-locales',
  setup(api) {
    api.onResolve({ filter: /locales[\\/]index\.js$/ }, (args) => {
      if (!/zod/.test(args.resolveDir)) return undefined;
      return { path: 'zod-locales-slim', namespace: 'zod-locales-slim' };
    });
    api.onLoad({ filter: /.*/, namespace: 'zod-locales-slim' }, () => ({
      contents: `export { default as en } from ${JSON.stringify(
        path.join(root, 'node_modules', 'zod', 'v4', 'locales', 'en.js')
      )};`,
      resolveDir: root,
      loader: 'js',
    }));
  },
};

for (const file of views) {
  const base = file.replace(/\.html$/, '');
  const srcHtml = path.join(root, 'ui-src', `${base}.html`);
  const srcJs = path.join(root, 'ui-src', `${base}.js`);
  if (!fs.existsSync(srcHtml) || !fs.existsSync(srcJs)) {
    console.error(`missing sources for ${base} (run scripts/extract-ui.mjs first)`);
    process.exit(1);
  }

  const result = await build({
    entryPoints: [srcJs],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    minify: true,
    legalComments: 'none',
    write: false,
    logLevel: 'warning',
    plugins: [slimZodLocales],
  });
  let bundle = result.outputFiles[0].text;
  // Official escaping: a literal </script inside the inline block would end it.
  bundle = bundle.replace(/<\/script/gi, '<\\/script');

  const template = fs.readFileSync(srcHtml, 'utf8');
  // NOTE: use a function replacer — a string replacement would interpret
  // $&, $`, $' sequences inside the bundle (zod contains "\\$&") and corrupt it.
  const out = template.replace(
    /<script type="module" src="\.\/[^"]+"><\/script>/,
    () => `<script type="module">\n${bundle}\n</script>`
  );
  if (out === template) {
    console.error(`no <script type="module" src> placeholder found in ${srcHtml}`);
    process.exit(1);
  }
  const dest = path.join(root, 'public', file);
  fs.writeFileSync(dest, out);
  console.log(
    `built public/${file}: bundle=${(bundle.length / 1024).toFixed(0)}KB total=${(out.length / 1024).toFixed(0)}KB`
  );
}
