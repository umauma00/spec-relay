// What every scenario shares, on the old and on the new system. Step
// definitions in steps/ import from here:
//
//   import { Given, When, Then, expect, at, adapter, secret } from '../support.mjs';
//
// The same steps run against both systems, so a step never branches on which
// side it runs: what differs between the two systems (how test data gets in,
// where a row is stored) goes in adapters/old.mjs and adapters/new.mjs, and a
// page path the new system changed on purpose goes in paths.json.
//
// Each scenario also records evidence for the business review: steps may call
// evidence.shot(page, caption), evidence.table(title, columns, rows),
// evidence.mail({ to, subject, body }) or evidence.text(title, text), and the
// last screen of every scenario that used a browser is kept on its own.
//
// Without any step asking, each scenario also records, for comparing the old
// and the new system and for finding what no scenario covers:
//   - the screens it went through (address and title) and the requests the
//     browser sent to the system (method and address), with the new system's
//     addresses written back as the old ones through paths.json;
//   - how many checks (expect) each step made: a 結果 step that checks nothing
//     passes on any system;
//   - what changed in the data, when the adapters have snapshot(): an async
//     function that returns { table: [rows] } with only the columns both
//     systems must keep the same (no times or generated numbers). It runs after
//     the reset and again after the scenario, so rows the 前提 steps put in
//     count as changes too: both adapters must put in the same values.
// bdd.mjs reads what this file writes; nothing here needs changing.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test as base, createBdd } from 'playwright-bdd';
import { expect as playwrightExpect } from '@playwright/test';

const env = process.env;
const HERE = path.dirname(fileURLToPath(import.meta.url));

// The system this run tests: 'old' or 'new'. Use it only to pick an adapter.
export const side = env.SPEC_RELAY_SIDE === 'new' ? 'new' : 'old';

// A sign-in value from an environment variable the person set in the terminal.
// Passwords and tokens are never written in a step or a file.
export function secret(name) {
  const value = env[name];
  if (!value) throw new Error(`the environment variable ${name} is not set; ask the person to set it in this terminal`);
  return value;
}

// The path of a page on the system under test. Write the old system's path;
// paths.json maps it to the new system's path where the new system changed it
// on purpose ({ "/order/confirm.php": "/orders/confirm" }).
let paths = {};
try { paths = JSON.parse(fs.readFileSync(path.join(HERE, 'paths.json'), 'utf8').replace(/^\uFEFF/, '')); } catch { /* no paths.json: the same paths */ }
let prefix = '';
try { prefix = new URL(env.SPEC_RELAY_BASE_URL).pathname.replace(/\/+$/, ''); } catch { /* no address: Playwright reports it */ }
export function at(oldPath) {
  const cut = oldPath.search(/[?#]/);
  const [pathname, rest] = cut < 0 ? [oldPath, ''] : [oldPath.slice(0, cut), oldPath.slice(cut)];
  return prefix + (side === 'new' ? paths[pathname] ?? pathname : pathname) + rest;
}

// The same page as the old system's path: what paths.json changed, back again
// (without the case and a trailing slash, which IIS and many routers ignore).
const pathKey = (p) => (p.length > 1 ? p.replace(/\/+$/, '') : p).toLowerCase();
const oldPath = new Map();
for (const [o, n] of Object.entries(paths)) if (!oldPath.has(pathKey(n))) oldPath.set(pathKey(n), o);
let home = null;
try { home = new URL(env.SPEC_RELAY_BASE_URL); } catch { /* no address */ }
// This machine under any of its names: a redirect from localhost to 127.0.0.1 stays on the system.
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);
const sameSystem = (u) => Boolean(home) && u.port === home.port && u.protocol === home.protocol
  && (u.hostname === home.hostname || (LOCAL.has(u.hostname) && LOCAL.has(home.hostname)));
// { path: as on the old system, actual: as the system under test has it, query } or null for another site.
function systemPath(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!sameSystem(u)) return null;
  let p = u.pathname;
  if (prefix && (p === prefix || p.startsWith(`${prefix}/`))) p = p.slice(prefix.length) || '/';
  const back = side === 'new' ? oldPath.get(pathKey(p)) ?? p : p;
  return { path: back, ...(back === p ? {} : { actual: p }), ...(u.search ? { query: u.search } : {}) };
}

// The checks each step makes: steps use this expect, which counts its calls.
let counting = null;
const tick = () => { if (counting) { const i = counting.step(); counting.counts[i] = (counting.counts[i] ?? 0) + 1; } };
const counted = (fn) => new Proxy(fn, { apply(target, self, args) { tick(); return Reflect.apply(target, self, args); } });
// expect.configure() and expect.extend() give another expect: it counts too.
const countingExpect = (inner) => new Proxy(inner, {
  apply(target, self, args) { tick(); return Reflect.apply(target, self, args); },
  get(target, key, receiver) {
    const value = Reflect.get(target, key, receiver);
    if (typeof value !== 'function') return value;
    if (key === 'soft' || key === 'poll') return counted(value);
    if (key === 'configure' || key === 'extend') return (...args) => countingExpect(value.apply(target, args));
    return value;
  },
});
export const expect = countingExpect(playwrightExpect);

// What changed between two snapshots: per table, the rows that came and went
// (a changed row is one of each).
const ROWS_KEPT = 200;
const rowKey = (row) => JSON.stringify(row && typeof row === 'object' ? Object.keys(row).sort().map((k) => [k, row[k]]) : row);
// At most this many screens and requests per scenario (a page that polls sends thousands).
const TRAIL_KEPT = 500;
const keepIn = (list, item, same) => {
  const last = list[list.length - 1];
  if (last && same(last, item)) return;
  if (list.length < TRAIL_KEPT) list.push(item); else list.cut = true;
};
export function dataChanges(before, after) {
  const changes = {};
  const tables = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].sort();
  for (const table of tables) {
    const left = new Map();
    for (const row of before?.[table] ?? []) { const k = rowKey(row); left.set(k, [...(left.get(k) ?? []), row]); }
    const added = [];
    for (const row of after?.[table] ?? []) {
      const k = rowKey(row);
      const same = left.get(k);
      if (same?.length) same.pop(); else added.push(row);
    }
    const removed = [...left.values()].flat();
    if (added.length || removed.length) changes[table] = { added: added.slice(0, ROWS_KEPT), removed: removed.slice(0, ROWS_KEPT), ...(added.length > ROWS_KEPT || removed.length > ROWS_KEPT ? { cut: true } : {}) };
  }
  return changes;
}

// What differs between the two systems, behind the same names on both sides.
const loaded = await import(pathToFileURL(path.join(HERE, 'adapters', `${side}.mjs`)).href);
export const adapter = loaded.default ?? loaded;

// Puts the test database back before each scenario: the --reset command of
// bdd.mjs, run in the target's folder.
function reset() {
  const command = env.SPEC_RELAY_RESET;
  if (!command) return;
  const [file, args] = process.platform === 'win32'
    // A failed cmdlet (Remove-Item, Copy-Item) sets $? but not an exit code.
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${command}\n$ok = $?; if ($LASTEXITCODE) { exit $LASTEXITCODE }; if (-not $ok) { exit 1 }`]]
    : ['/bin/sh', ['-c', command]];
  const run = spawnSync(file, args, { cwd: env.SPEC_RELAY_ROOT || process.cwd(), encoding: 'utf8', windowsHide: true, timeout: 10 * 60 * 1000 });
  if (run.status !== 0) throw new Error(`the --reset command failed (${run.error?.message ?? `exit code ${run.status}`}): ${command}\n${(run.stderr || run.stdout || '').slice(-2000)}`);
}

const OUT = env.SPEC_RELAY_BDD_OUT;
const clip = (text, size) => (text.length > size ? `${text.slice(0, size)}…` : text);

export const test = base.extend({
  // Evidence of what the scenario showed, for the review page.
  evidence: async ({ $bddContext }, use) => {
    const items = [];
    const stepOf = () => {
      const i = $bddContext.stepIndex;
      const step = $bddContext.bddTestData?.steps?.[i];
      return { step: i, stepText: step?.textWithKeyword ?? '' };
    };
    const keep = (item) => { items.push({ ...stepOf(), ...item }); };
    const capture = async (page) => {
      const bytes = await page.screenshot({ type: 'jpeg', quality: 70, animations: 'disabled', caret: 'hide' });
      if (!OUT) return null;
      const file = `${crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 20)}.jpg`;
      fs.writeFileSync(path.join(OUT, file), bytes);
      return file;
    };
    const api = {
      items,
      // Recorded by the kit, not by steps: screens, requests, the last screen.
      trail: { visits: [], requests: [], last: null },
      stepOf,
      capture,
      async shot(page, caption = '') {
        keep({ kind: 'shot', caption: String(caption), file: await capture(page) });
      },
      table(title, columns, rows) { keep({ kind: 'table', title: String(title), columns: columns.map(String), rows: rows.map((r) => r.map((c) => String(c ?? ''))) }); },
      mail({ to = '', subject = '', body = '' }) { keep({ kind: 'mail', to: String(to), subject: String(subject), body: String(body) }); },
      text(title, text) { keep({ kind: 'text', title: String(title), text: String(text) }); },
    };
    await use(api);
  },
  // The screens and requests of a scenario that used a browser, and its last
  // screen (shown on the review page when the steps showed none).
  page: async ({ page, evidence }, use) => {
    const { trail } = evidence;
    // Every screen the main frame shows, single-page routes (pushState) included,
    // in order; its title once the page has one.
    const titles = [];
    const readTitle = (visit) => { titles.push(page.title().then((t) => { if (t && !visit.title) visit.title = t; }, () => {})); };
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return;
      const where = systemPath(frame.url());
      if (where === null) return;
      const visit = { step: evidence.stepOf().step, ...where, title: '' };
      keepIn(trail.visits, visit, (a, b) => a.path === b.path && a.query === b.query && a.step === b.step);
      readTitle(trail.visits[trail.visits.length - 1]);
    });
    page.on('domcontentloaded', () => { const visit = trail.visits[trail.visits.length - 1]; if (visit && !visit.title) readTitle(visit); });
    page.on('request', (request) => {
      const type = request.resourceType();
      if (!['document', 'xhr', 'fetch'].includes(type)) return;
      const where = systemPath(request.url());
      if (where !== null) keepIn(trail.requests, { step: evidence.stepOf().step, method: request.method(), type, ...where }, (a, b) => a.method === b.method && a.path === b.path && a.query === b.query && a.step === b.step);
    });
    await use(page);
    if (!page.isClosed()) { const visit = trail.visits[trail.visits.length - 1]; if (visit && !visit.title) readTitle(visit); }
    await Promise.all(titles);
    if (!OUT || page.isClosed() || page.url() === 'about:blank') return;
    try {
      trail.last = await evidence.capture(page);
      if (!evidence.items.some((item) => item.kind === 'shot')) evidence.items.push({ ...evidence.stepOf(), kind: 'shot', caption: '最後の画面', file: trail.last });
    } catch { /* the page could not be captured: the scenario's own result stands */ }
  },
  // Before each scenario: the reset. After it: what happened, for bdd.mjs.
  specRelayRecord: [async ({ $bddContext, $testInfo, evidence }, use) => {
    const info = $testInfo;
    const counts = [];
    let data = null;
    const write = (status, error, failedStep) => {
      if (!OUT) return;
      const record = {
        uri: $bddContext.featureUri,
        line: $bddContext.bddTestData?.pickleLine ?? null,
        title: info.title,
        tags: $bddContext.tags,
        status,
        error: clip(String(error ?? '').replace(/\u001b\[[0-9;]*m/g, ''), 2000),
        failedStep,
        durationMs: info.duration,
        evidence: evidence.items,
        visits: evidence.trail.visits,
        requests: evidence.trail.requests,
        ...(evidence.trail.visits.cut || evidence.trail.requests.cut ? { trailCut: true } : {}),
        last: evidence.trail.last,
        steps: ($bddContext.bddTestData?.steps ?? []).length,
        checks: Array.from({ length: Math.max(counts.length, ($bddContext.bddTestData?.steps ?? []).length) }, (_, i) => counts[i] ?? 0),
        data,
      };
      fs.writeFileSync(path.join(OUT, `${crypto.randomUUID()}.json`), JSON.stringify(record));
    };
    // A failed reset is the scenario's failure, with the reason, not a scenario that did not run.
    try { reset(); } catch (error) { write('failed', error.message, null); throw error; }
    const snapshot = typeof adapter.snapshot === 'function' ? adapter.snapshot.bind(adapter) : null;
    let before = null;
    if (snapshot) {
      try { before = await snapshot(); if (!before || typeof before !== 'object') { data = { error: 'snapshot() returned no { table: [rows] } object' }; before = null; } } catch (error) { data = { error: `snapshot() before the scenario: ${error.message}` }; }
    }
    counting = { counts, step: () => $bddContext.stepIndex };
    try { await use(); } finally { counting = null; }
    if (snapshot && before) { try { data = { changes: dataChanges(before, await snapshot()) }; } catch (error) { data = { error: `snapshot() after the scenario: ${error.message}` }; } }
    const failed = info.status !== 'passed' && info.status !== 'skipped';
    write(info.status, failed ? info.error?.message ?? info.errors?.[0]?.message ?? '' : '', failed ? $bddContext.stepIndex : null);
  }, { auto: true }],
});

export const { Given, When, Then } = createBdd(test);
