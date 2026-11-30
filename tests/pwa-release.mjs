import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = (name) => readFile(new URL(name, root), 'utf8');
const [core, html, app, api, db, worker, release, css] = await Promise.all([
  read('core.js'), read('index.html'), read('app.js'), read('api.js'), read('db.js'), read('service-worker.js'), read('release-info.json'), read('styles.css')
]);

const version = core.match(/APP_VERSION = '([^']+)'/)?.[1];
assert.match(version, /^\d{4}\.\d{2}\.\d{2}\.\d+$/);
assert.equal(JSON.parse(release).version, version);
assert.equal(JSON.parse(release).buildId, core.match(/APP_BUILD = '([^']+)'/)?.[1]);
assert.ok(worker.includes(`WORKER_VERSION = '${version}'`));
assert.ok(css.startsWith(`/* Release ${version} */`));
assert.match(worker, /CACHE_NAME = `\$\{CACHE_PREFIX\}\$\{WORKER_VERSION\}`/);
assert.match(worker, /new Request\(asset, \{ cache: 'reload' \}\)/);
assert.match(worker, /key\.startsWith\(CACHE_PREFIX\).*key !== CACHE_NAME/s);

for (const asset of ['styles.css', 'manifest.webmanifest', 'app.js']) {
  assert.ok(html.includes(`./${asset}?v=${version}`), `${asset} sem versão no HTML`);
}
for (const asset of ['core.js', 'db.js', 'api.js']) {
  assert.ok(app.includes(`./${asset}?v=${version}`), `${asset} sem versão no app.js`);
}
assert.ok(api.includes(`./config.js?v=${version}`));
assert.ok(db.includes(`./core.js?v=${version}`));
for (const asset of ['styles.css', 'config.js', 'core.js', 'db.js', 'api.js', 'app.js', 'operational-features.js', 'occurrence-card.js', 'fiscal-admin.js', 'fiscal-workspace.js', 'fiscal-drafts.js', 'supervisor-conformity.js', 'supervisor-financial.js', 'release-compatibility.js', 'sync-queue.js', 'supervisor-monitoring.js', 'occurrence-excel.js', 'occurrence-excel-worker.js', 'manifest.webmanifest']) {
  assert.ok(worker.includes(`versioned('./${asset}')`), `${asset} ausente do cache versionado`);
}
assert.ok(worker.includes("'./vendor/exceljs-4.4.0.min.js'"));

assert.match(app, /worker\.postMessage\(\{ type: 'SKIP_WAITING', version: target \}\)/);
assert.match(app, /navigator\.serviceWorker\.addEventListener\('controllerchange'/);
assert.match(app, /currentWorkerVersion\(navigator\.serviceWorker\.controller\) !== target/);
assert.match(app, /sessionStorage\.setItem\(UPDATE_HANDOFF_KEY, JSON\.stringify\(handoff\)\)/);
assert.match(app, /sessionStorage\.setItem\(key, '1'\);\s*location\.reload\(\)/);
assert.equal((html.match(/value="cancel" formnovalidate/g) || []).length >= 2, true);
assert.match(html, /id="decisionReason"[^>]*required/);

console.log(JSON.stringify({ passed: true, version, cache: `ocorrencias-bq-${version}` }, null, 2));
