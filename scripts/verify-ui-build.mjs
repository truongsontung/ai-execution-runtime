// Verify built MCP App HTML is structurally sound and the bundle is intact.
import fs from 'node:fs';

let fail = 0;
const ok = (label, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ' :: ' + extra : ''}`);
  if (!cond) fail++;
};

for (const f of ['public/permission-app.html', 'public/task-app.html']) {
  const h = fs.readFileSync(f, 'utf8');
  const opens = (h.match(/<script/g) || []).length;
  const closes = (h.match(/<\/script>/g) || []).length;
  const placeholder = (h.match(/src="\.\/[a-z-]+\.js"/g) || []).length;
  const esm = h.includes('esm.sh');
  ok(`${f}: exactly one <script> pair`, opens === 1 && closes === 1, `opens=${opens} closes=${closes}`);
  ok(`${f}: no leftover src placeholder`, placeholder === 0, `count=${placeholder}`);
  ok(`${f}: no esm.sh CDN reference`, !esm);
  // ChatGPT refused to mount widgets whose single-file HTML was >300KB
  // (4x resources/read retries, never an iframe). Keep the payload small.
  const bytes = Buffer.byteLength(h);
  ok(`${f}: widget payload under 200KB`, bytes < 200 * 1024, `${bytes} bytes`);
  ok(`${f}: contains ui/initialize handshake`, h.includes('ui/initialize'));
  // The corruption bug: $& in the bundle must survive as literal $&.
  ok(`${f}: zod "\\$&" sequence intact`, h.includes('\\$&'));
  // No injected placeholder tags inside the bundle.
  ok(`${f}: no injected placeholder tags`, !h.includes('</script><script type="module" src='));
}

// permission app logic markers
const p = fs.readFileSync('public/permission-app.html', 'utf8');
ok('permission app: has Plan/Build mode buttons', p.includes('id="plan"') && p.includes('id="build"'));
ok('permission app: calls permission_get', p.includes('permission_get'));
ok('permission app: calls permission_set', p.includes('permission_set'));
ok('permission app: connects', p.includes('app.connect()'));

console.log(fail ? `\n${fail} FAILED` : '\nALL UI BUILD CHECKS PASSED');
process.exit(fail ? 1 : 0);
