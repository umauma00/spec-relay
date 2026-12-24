// What every scenario shares, on the old and on the new system. Step
// definitions in steps/ import from here:
//
//   import { Given, When, Then, expect, at, adapter, secret } from '../support.mjs';
//
// The same steps run against both systems, so a step never branches on which
// side it runs: what differs between the two systems (how test data gets in,
// where a row is stored) goes in adapters/old.mjs and adapters/new.mjs, what
// only one feature needs of that in adapters/old/<ID>.mjs and
// adapters/new/<ID>.mjs, and a page path the new system changed on purpose in
// paths.json.
//
// Each scenario also records evidence for the business review: steps may call
// evidence.shot(page, caption), evidence.table(title, columns, rows),
// evidence.mail({ to, cc, bcc, subject, body }) or evidence.text(title, text), and the
// last screen of every scenario that used a browser is kept on its own.
//
// Without any step asking, each scenario also records, for comparing the old
// and the new system and for finding what no scenario covers:
//   - the screens it went through (address and title), in every window it
//     opened (pop-ups included), and the requests the browser sent to the system (method and address), with the new system's
//     addresses written back as the old ones through paths.json;
//   - how many checks (expect) each step made: a 結果 step that checks nothing
//     passes on any system;
//   - what changed in the data, when the adapters have snapshot(): an async
//     function that returns { table: [rows] } with only the columns both
//     systems must keep the same (no times or generated numbers). It runs after
//     the reset and again after the scenario, so rows the 前提 steps put in
//     count as changes too: both adapters must put in the same values.
//   - what the system sent to the outside systems of tests/bdd/stubs.json
//     (calls, and mails as the business reads them), played by the kit the
//     same way on both systems; steps read them with outside.calls(name) and
//     outside.mails(name), and may set a reply with outside.reply(name, rule).
//
// Two steps come with the kit. For signing in:
//   前提 「営業担当」としてログインしている      (or 「営業担当」でログインしている)
// It calls signIn({ page, context, user: '営業担当', secret }) of the adapter, which
// signs in its own way (design.md ログインの扱い): through the login screen with
// a test account whose values come from secret(), or through a switch only a
// test copy has (never a real IdP or AD of production). The step is the same
// on both systems; only the adapters differ.
//
// And for behavior that depends on the date:
//   前提 今日は 2026年12月30日 である        (or 2026-12-30, 2026/12/30)
//   前提 現在は 2026年12月30日 23:59 である
// The time is Japan's (the configuration's Asia/Tokyo). It sets the clock of
// the scenario's page (not of other pages it opens) and calls setNow(date) of the adapter, which
// sets the system's clock its own way (design.md 日時の扱い); after the
// scenario it calls setNow(null). A system without setNow cannot run it.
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
const localHttps = home?.protocol === 'https:' && LOCAL.has(home.hostname);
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
// Keep in sync with scripts/bdd-trail.mjs. Only column names fold case.
function plain(value) {
  if (value == null) return null;
  if (Array.isArray(value)) return value.map(plain);
  if (typeof value !== 'object') return String(value);
  // A Date (what database drivers give for a datetime column) or a Buffer has
  // no keys that tell its value: count it as the JSON the record keeps.
  if (typeof value.toJSON === 'function') return plain(value.toJSON());
  return Object.fromEntries(Object.keys(value).sort().map(k => [k, plain(value[k])]));
}
export function rowKey(row) {
  const columns = row && typeof row === 'object' && !Array.isArray(row)
    ? Object.fromEntries(Object.entries(row).map(([k, v]) => [k.toLowerCase(), v])) : row;
  return JSON.stringify(plain(columns));
}
function summarizeKeys(keys) {
  const counts = new Map();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  const sorted = [...counts.keys()].sort().map(key => [key, counts.get(key)]);
  return { count: keys.length, digest: crypto.createHash('sha256').update(JSON.stringify(sorted)).digest('hex') };
}
export const summarizeRows = rows => summarizeKeys(rows.map(rowKey));
// At most this many screens and requests per scenario (a page that polls sends thousands).
const TRAIL_KEPT = 500;
const keepIn = (list, item, same) => {
  const last = list[list.length - 1];
  if (last && same(last, item)) return;
  if (list.length < TRAIL_KEPT) list.push(item); else list.cut = true;
};
export function dataChanges(before, after) {
  const changes = Object.create(null);
  const tables = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].sort();
  for (const table of tables) {
    const original = before?.[table] ?? [];
    const left = new Map();
    original.forEach((row, index) => {
      const key = rowKey(row);
      if (!left.has(key)) left.set(key, []);
      left.get(key).push(index);
    });
    const matched = new Set();
    const added = [];
    for (const row of after?.[table] ?? []) {
      const same = left.get(rowKey(row));
      if (same?.length) matched.add(same.pop()); else added.push(row);
    }
    const removed = original.filter((_, index) => !matched.has(index));
    if (added.length || removed.length) changes[table] = {
      totals: { added: summarizeRows(added), removed: summarizeRows(removed) },
      added: added.slice(0, ROWS_KEPT), removed: removed.slice(0, ROWS_KEPT),
      ...(added.length > ROWS_KEPT || removed.length > ROWS_KEPT ? { cut: true } : {}),
    };
  }
  return changes;
}

function validateSnapshot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.values(value).every(Array.isArray)) {
    throw new Error('snapshot() はテーブルごとの行配列を返してください');
  }
  return value;
}

const writeQueryKeys = new Set((env.SPEC_RELAY_WRITE_QUERY_KEYS ?? '').split(',').map(k => k.trim()).filter(Boolean));
function recordRequest(trail, request, step) {
  const where = systemPath(request.url());
  if (!where) return;
  const method = request.method().toUpperCase();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const query = new URLSearchParams([...new URLSearchParams(where.query)].filter(([k]) => writeQueryKeys.has(k)));
    query.sort();
    const path = where.path + (query.size ? `?${query}` : '');
    const key = `${method} ${path}`;
    if (!trail.writes.has(key)) trail.writes.set(key, { method, path, count: 0 });
    trail.writes.get(key).count++;
  }
  const type = request.resourceType();
  if (['document', 'xhr', 'fetch'].includes(type)) {
    keepIn(trail.requests, { step, method, type, ...where }, (a, b) => a.method === b.method && a.path === b.path && a.query === b.query && a.step === b.step);
  }
}

// What differs between the two systems, behind the same names on both sides:
// adapters/<side>.mjs, which every feature shares, and the feature's own
// adapters/<side>/<ID>.mjs beside it when there is one (bdd.mjs passes its path).
const loadAdapter = async (rel) => { const m = await import(pathToFileURL(path.join(HERE, rel)).href); return m.default ?? m; };
export function joinAdapters(shared, own, name) {
  const joined = Object.create(shared);
  const add = (key, value) => Object.defineProperty(joined, key, { value, enumerable: true, configurable: true, writable: true });
  for (const key of Object.keys(own)) {
    if (key === 'snapshot' && typeof shared.snapshot === 'function') {
      // The feature's own tables beside the shared ones.
      add(key, async () => {
        const a = validateSnapshot(await shared.snapshot());
        const b = validateSnapshot(await own.snapshot.call(joined));
        const twice = Object.keys(b).filter((t) => Object.keys(a).some((x) => x.toLowerCase() === t.toLowerCase()));
        if (twice.length) throw new Error(`${name} の snapshot() が共通のアダプターと同じ表を返しています（${twice.join('、')}）`);
        return { ...a, ...b };
      });
    } else if (key in shared) throw new Error(`${name} and the shared adapter both have ${key}: keep it in one of them`);
    else add(key, own[key]);
  }
  return joined;
}
const sharedAdapter = await loadAdapter(`adapters/${side}.mjs`);
export const adapter = env.SPEC_RELAY_BDD_ADAPTER
  ? joinAdapters(sharedAdapter, await loadAdapter(env.SPEC_RELAY_BDD_ADAPTER), env.SPEC_RELAY_BDD_ADAPTER) : sharedAdapter;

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

// The outside systems, played by the kit (bdd.mjs) during the run.
const CONTROL = env.SPEC_RELAY_OUTSIDE;
async function ask(where, body) {
  if (!CONTROL) throw new Error('no outside systems in this run: tests/bdd/stubs.json names them, and bdd.mjs plays them');
  const r = await fetch(`${CONTROL}${where}`, { method: 'POST', body: JSON.stringify(body ?? {}), signal: AbortSignal.timeout(15000) });
  const data = await r.json();
  if (data.error) throw new Error(data.error);
  return data;
}
export const outside = {
  // This scenario's reply to a call: { method, path, query, status, headers, json or body }.
  async reply(name, rule) { await ask('/reply', { name, rule }); },
  // What the system sent so far in this scenario: [{ method, path, query, body, status }].
  async calls(name) { return (await ask('/calls')).calls[name] ?? []; },
  // The mails it sent so far: [{ from, to, cc, subject, body, attachments }].
  async mails(name) { return (await ask('/calls')).mails[name] ?? []; },
};

// The date the scenario runs at (the kit's own step below), until its end.
let clockSet = false;
const JST = '+09:00';
export function parseNow(text) {
  const m = String(text).match(/^(\d{4})(?:年|-|\/)(\d{1,2})(?:月|-|\/)(\d{1,2})日?(?:\s*(\d{1,2})[:：](\d{2})(?:[:：](\d{2}))?)?$/);
  if (!m) return null;
  const [, y, mo, d, h = '12', mi = '00', s = '00'] = m;
  const two = (n) => String(n).padStart(2, '0');
  const date = new Date(`${y}-${two(mo)}-${two(d)}T${two(h)}:${mi}:${s}${JST}`);
  // 2026-02-30 is not a day.
  const back = new Date(date.getTime() + 9 * 3600 * 1000);
  if (Number.isNaN(date.getTime()) || back.getUTCMonth() + 1 !== Number(mo) || back.getUTCDate() !== Number(d)) return null;
  return date;
}

// The mails the system sent that no step showed, as evidence. A step showed a
// mail when its subject is the same and everyone it went to is named; a step
// that names nobody, when the text is the same. One shown mail stands for one
// sent mail: the same subject to a customer and to an administrator is two.
const addresses = (text) => text.match(/[\w.!#$%&'*+/=?^`{|}~-]+@[\w.-]*\w/g)?.map((a) => a.replace(/^'/, '')) ?? [];
export function unshownMails(items, mails) {
  const shown = items.filter((e) => e.kind === 'mail');
  const out = [];
  for (const m of mails) {
    const people = [...(m.to ?? []), ...(m.cc ?? []), ...(m.bcc ?? [])];
    const i = shown.findIndex((e) => {
      if (e.subject !== m.subject) return false;
      const named = [e.to, e.cc, e.bcc].filter(Boolean).join(' ').toLowerCase();
      return named ? people.every((a) => addresses(named).includes(a.toLowerCase())) : Boolean(e.body.trim()) && m.body.includes(e.body.trim()) && !m.cc?.length && !m.bcc?.length;
    });
    if (i >= 0) { shown.splice(i, 1); continue; }
    const list = (who) => (who ?? []).join(', ');
    out.push({ step: null, stepText: 'シナリオの間にシステムが送ったメール', kind: 'mail', to: list(m.to), ...(m.cc?.length ? { cc: list(m.cc) } : {}), ...(m.bcc?.length ? { bcc: list(m.bcc) } : {}), subject: m.subject, body: m.body, auto: true });
  }
  return out;
}

const OUT = env.SPEC_RELAY_BDD_OUT;
const clip = (text, size) => (text.length > size ? `${text.slice(0, size)}…` : text);

export const test = base.extend({
  // A test copy on this machine often has a development certificate the browser
  // does not know (IIS Express, ASP.NET Core); a system on another host must
  // have a valid one.
  ignoreHTTPSErrors: async ({ ignoreHTTPSErrors }, use) => { await use(ignoreHTTPSErrors || localHttps); },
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
      mail({ to = '', cc = '', bcc = '', subject = '', body = '' }) { keep({ kind: 'mail', to: String(to), ...(String(cc) ? { cc: String(cc) } : {}), ...(String(bcc) ? { bcc: String(bcc) } : {}), subject: String(subject), body: String(body) }); },
      text(title, text) { keep({ kind: 'text', title: String(title), text: String(text) }); },
    };
    await use(api);
  },
  // The screens and requests of a scenario that used a browser, in every window
  // it opened: old business systems do much of their work in pop-ups.
  context: async ({ context, evidence }, use) => {
    const { trail } = evidence;
    trail.writes = new Map();
    // From the context, not the page: the first request of a pop-up comes before its page does.
    context.on('request', (request) => recordRequest(trail, request, evidence.stepOf().step));
    // Every screen the main frame of a window shows, single-page routes
    // (pushState) included, in order; its title once the page has one.
    const titles = [];
    const ends = [];
    context.on('page', (page) => {
      let last = null;
      const readTitle = (visit) => { titles.push(page.title().then((t) => { if (t && !visit.title) visit.title = t; }, () => {})); };
      const arrived = () => {
        const where = systemPath(page.url());
        if (where === null) return;
        const visit = { step: evidence.stepOf().step, ...where, title: '' };
        keepIn(trail.visits, visit, (a, b) => a.path === b.path && a.query === b.query && a.step === b.step);
        last = trail.visits[trail.visits.length - 1];
        readTitle(last);
      };
      page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) arrived(); });
      page.on('domcontentloaded', () => { if (last && !last.title) readTitle(last); });
      ends.push(() => { if (last && !last.title && !page.isClosed()) readTitle(last); });
      // A pop-up may have arrived at its first address already.
      arrived();
    });
    trail.settle = async () => { for (const end of ends) end(); await Promise.all(titles); };
    await use(context);
    await trail.settle();
  },
  // Its last screen (shown on the review page when the steps showed none).
  page: async ({ page, evidence }, use) => {
    const { trail } = evidence;
    await use(page);
    // Before the page closes: a title is read from the open page.
    await trail.settle?.();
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
    let stateAfter = null;
    let outsideSeen = null;
    const ids = ($bddContext.tags ?? []).filter((t) => t.startsWith('@id:')).map((t) => t.slice(4));
    const write = (status, error, failedStep) => {
      if (!OUT) return;
      const record = {
        uri: $bddContext.featureUri,
        line: $bddContext.bddTestData?.pickleLine ?? null,
        title: info.title,
        tags: $bddContext.tags,
        status,
        // biome-ignore lint/suspicious/noControlCharactersInRegex: strips ANSI escape sequences from error messages.
        error: clip(String(error ?? '').replace(/\u001b\[[0-9;]*m/g, ''), 2000),
        failedStep,
        durationMs: info.duration,
        evidence: evidence.items,
        visits: evidence.trail.visits,
        requests: evidence.trail.requests,
        writeCounts: evidence.trail.writes ? [...evidence.trail.writes.values()] : null,
        ...(stateAfter ? { stateAfter } : {}),
        ...(evidence.trail.visits.cut || evidence.trail.requests.cut ? { trailCut: true } : {}),
        last: evidence.trail.last,
        steps: ($bddContext.bddTestData?.steps ?? []).length,
        checks: Array.from({ length: Math.max(counts.length, ($bddContext.bddTestData?.steps ?? []).length) }, (_, i) => counts[i] ?? 0),
        data,
        ...(outsideSeen ? { outside: outsideSeen } : {}),
      };
      fs.writeFileSync(path.join(OUT, `${crypto.randomUUID()}.json`), JSON.stringify(record));
    };
    // A failed reset is the scenario's failure, with the reason, not a scenario that did not run.
    try {
      reset();
      if (CONTROL) await ask('/begin', { feature: ids[0] ?? null, scenario: ids[ids.length - 1] ?? null, line: $bddContext.bddTestData?.pickleLine ?? null });
    } catch (error) { write('failed', `${error.message}${CONTROL && !/--reset/.test(error.message) ? ' (the kit\'s outside systems did not answer)' : ''}`, null); throw error; }
    const snapshot = typeof adapter.snapshot === 'function' ? adapter.snapshot.bind(adapter) : null;
    let before = null;
    if (snapshot) {
      try { before = validateSnapshot(await snapshot()); }
      catch (error) { data = { error: `実行前の snapshot()：${error.message}` }; }
    }
    counting = { counts, step: () => $bddContext.stepIndex };
    try { await use(); } finally { counting = null; }
    // A system left on another date would run the next scenarios on it: that fails this one.
    let after = null;
    if (clockSet) {
      clockSet = false;
      try { await adapter.setNow(null); } catch (error) { after = `setNow(null) after the scenario could not put the date back: ${error.message}`; }
    }
    if (CONTROL) {
      try {
        const seen = await ask('/end');
        outsideSeen = seen;
        // A mail is evidence the business reads, also when no step showed it.
        evidence.items.push(...unshownMails(evidence.items, Object.values(seen.mails).flat()));
      } catch (error) { outsideSeen = { error: error.message }; }
    }
    if (snapshot) {
      try {
        const result = validateSnapshot(await snapshot());
        stateAfter = { tables: Object.fromEntries(Object.entries(result).map(([table, rows]) => [table, rows.length])) };
        if (before) data = { changes: dataChanges(before, result) };
      } catch (error) {
        data = { error: `実行後の snapshot()：${error.message}` };
        stateAfter ??= data;
      }
    }
    const failed = info.status !== 'passed' && info.status !== 'skipped';
    if (after && !failed) { write('failed', after, null); throw new Error(after); }
    write(info.status, failed ? info.error?.message ?? info.errors?.[0]?.message ?? '' : '', failed ? $bddContext.stepIndex : null);
  }, { auto: true }],
});

export const { Given, When, Then } = createBdd(test);

// The kit's step for signing in: how is the adapter's (design.md ログインの扱い).
Given(/^「([^」]+)」(?:として|で)ログインしている$/, async ({ page, context }, user) => {
  if (typeof adapter.signIn !== 'function') {
    throw new Error(`adapters/${side}.mjs has no signIn({ page, context, user, secret }): write how this system signs in 「${user}」 during the tests (docs/BDD.md ログイン)`);
  }
  await adapter.signIn({ page, context, user, secret });
});

// The kit's step for the date: the browser and the system under test.
Given(/^(?:今日|現在)は (.+?) (?:である|とする)$/, async ({ page }, when) => {
  const date = parseNow(when);
  if (!date) throw new Error(`「${when}」 is not a date: write 2026年12月30日, 2026-12-30 or 2026/12/30, with a time like 23:59 if it matters`);
  if (typeof adapter.setNow !== 'function') {
    throw new Error(`adapters/${side}.mjs has no setNow(date): this system cannot be set to another date yet (docs/BDD.md 日時: a setting the system reads, a shifted clock for its process, or the dates in the test data)`);
  }
  clockSet = true;
  await adapter.setNow(date);
  await page.clock.setSystemTime(date);
});
