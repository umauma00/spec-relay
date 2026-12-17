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
// bdd.mjs reads what this file writes; nothing here needs changing.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test as base, createBdd } from 'playwright-bdd';

export { expect } from '@playwright/test';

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
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${command}; $ok = $?; if ($LASTEXITCODE) { exit $LASTEXITCODE }; if (-not $ok) { exit 1 }`]]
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
    const api = {
      items,
      async shot(page, caption = '') {
        const bytes = await page.screenshot({ type: 'jpeg', quality: 70, animations: 'disabled', caret: 'hide' });
        let file = null;
        if (OUT) {
          file = `${crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 20)}.jpg`;
          fs.writeFileSync(path.join(OUT, file), bytes);
        }
        keep({ kind: 'shot', caption: String(caption), file });
      },
      table(title, columns, rows) { keep({ kind: 'table', title: String(title), columns: columns.map(String), rows: rows.map((r) => r.map((c) => String(c ?? ''))) }); },
      mail({ to = '', subject = '', body = '' }) { keep({ kind: 'mail', to: String(to), subject: String(subject), body: String(body) }); },
      text(title, text) { keep({ kind: 'text', title: String(title), text: String(text) }); },
    };
    await use(api);
  },
  // The last screen of a scenario that used a browser and showed no screen of its own.
  page: async ({ page, evidence }, use) => {
    await use(page);
    if (!OUT || page.isClosed() || evidence.items.some((item) => item.kind === 'shot')) return;
    try { await evidence.shot(page, '最後の画面'); } catch { /* the page could not be captured: the scenario's own result stands */ }
  },
  // Before each scenario: the reset. After it: what happened, for bdd.mjs.
  specRelayRecord: [async ({ $bddContext, $testInfo, evidence }, use) => {
    const info = $testInfo;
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
      };
      fs.writeFileSync(path.join(OUT, `${crypto.randomUUID()}.json`), JSON.stringify(record));
    };
    // A failed reset is the scenario's failure, with the reason, not a scenario that did not run.
    try { reset(); } catch (error) { write('failed', error.message, null); throw error; }
    await use();
    const failed = info.status !== 'passed' && info.status !== 'skipped';
    write(info.status, failed ? info.error?.message ?? info.errors?.[0]?.message ?? '' : '', failed ? $bddContext.stepIndex : null);
  }, { auto: true }],
});

export const { Given, When, Then } = createBdd(test);
