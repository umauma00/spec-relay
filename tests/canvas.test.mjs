import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { register } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { startServer, pageHtml, answersPrompt, state, questions } from '../scripts/canvas.mjs';
import { tempDir, write } from './helpers.mjs';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const question = (n, category, recommendation, answer = '（未回答）') => `\n### Q${n} ${category}：その${n}\n\n- **分類**：${category}\n- **質問**：<b>試験</b>はありますか。\n- **根拠**：\`app/Q${n}.php\`\n- **推奨**：${recommendation}\n- **理由**：取り消せない。\n- **答え**：${answer}\n`;

function repo() {
  const dir = tempDir();
  write(dir, 'migration/kit.json', JSON.stringify({ oldSystem: 'runs', language: 'ja' }));
  write(dir, 'migration/plan.md', '# 移行の計画\n\n## 機能\n\n| 順番 | ID | 機能 | コンテキスト | 入口 |\n|---|---|---|---|---|\n| 1 | ORD | 注文を確定する | 受注 | `/cart.php` |\n');
  write(dir, 'migration/survey/hearing.md', `# ヒアリング\n\n## 元のシステムを動かせるか\n\n検証サーバー\n\n## 調査のあとの質問\n${question(1, '外部のシステム', '段階4')}${question(2, 'ログイン', '役割ごとのシード')}${question(3, '順番', '', '受注から')}`);
  return dir;
}

// A request with the Host header the caller chooses (fetch does not allow changing it).
function raw(url, { method = 'GET', headers = {}, body } = {}) {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: u.port, path: u.pathname + u.search, method, headers }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('the questions page shows each question with its evidence and recommendation, escaped, and answers only the open ones', () => {
  const dir = repo();
  const qs = questions(dir);
  assert.deepEqual(qs.map((q) => [q.heading, q.open]), [['Q1 外部のシステム：その1', true], ['Q2 ログイン：その2', true], ['Q3 順番：その3', false]]);
  const html = pageHtml(dir, 'questions', { token: 't0k', nonce: 'n0n' });
  assert.match(html, /質問（未回答 2）/);
  assert.match(html, /&lt;b&gt;試験&lt;\/b&gt;/, 'text from the file is escaped');
  assert.doesNotMatch(html, /<b>試験/);
  assert.match(html, /<code>app\/Q1\.php<\/code>/);
  assert.match(html, /<span class="rec">段階4<\/span>/);
  assert.match(html, /value="recommended" checked/);
  assert.match(html, /<dt>答え<\/dt><dd>受注から<\/dd>/);
  assert.match(html, /<script nonce="n0n">/);
  // The answers become one chat message, in the person's words; a question answered meanwhile is left out.
  const r = answersPrompt(dir, [
    { heading: 'Q1 外部のシステム：その1', choice: 'recommended' },
    { heading: 'Q2 ログイン：その2', choice: 'other', text: '管理者は\nない' },
    { heading: 'Q3 順番：その3', choice: 'other', text: '出荷から' },
    { heading: 'Q9 ない', choice: 'recommended' },
  ]);
  assert.equal(r.ok, true);
  assert.equal(r.count, 2);
  assert.match(r.prompt, /^\[canvas\] 調査のあとの質問への答え/);
  assert.match(r.prompt, /- Q1 外部のシステム：その1：推奨どおり：段階4/);
  assert.match(r.prompt, /- Q2 ログイン：その2：管理者は ない/);
  assert.doesNotMatch(r.prompt, /Q3|Q9/);
  assert.match(answersPrompt(dir, [{ heading: 'Q2 ログイン：その2', choice: 'unknown', text: '' }]).prompt, /Q2 ログイン：その2：分からない$/m);
  assert.equal(answersPrompt(dir, [{ heading: 'Q2 ログイン：その2', choice: 'other', text: ' ' }]).ok, false, 'an empty answer is no answer');
  assert.equal(answersPrompt(dir, []).ok, false);
  assert.equal(answersPrompt(dir, 'x').ok, false);
});

test('the progress page shows the approvals, the features and what comes next', () => {
  const dir = repo();
  const html = pageHtml(dir, 'progress');
  assert.match(html, /元のシステム<\/th><td>動かせる/);
  assert.match(html, /調査<\/th><td><span class="warn">未承認/);
  assert.match(html, /<code>ORD<\/code><\/td><td>注文を確定する/);
  assert.match(html, /シナリオを書く/);
  const empty = tempDir();
  assert.match(pageHtml(empty, 'questions'), /migration\/kit\.json がありません/);
  assert.equal(state(empty).questions.length, 0);
});

test('the server answers only its own host, token and page, and passes answers to the chat', async () => {
  const dir = repo();
  const asked = [];
  const server = await startServer({ root: dir, ask: async (m) => { asked.push(m); } });
  try {
    const url = server.url('questions');
    const page = await fetch(url);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /script-src 'nonce-[^']+'/);
    assert.equal((await fetch(url.replace(/\/[^/]+\/questions$/, '/wrong/questions'))).status, 404);
    assert.equal((await raw(url, { headers: { host: 'evil.example' } })).status, 421);
    const base = url.replace(/\/questions$/, '');
    // State: only for the page, with the version and a move asked by the agent.
    assert.equal((await fetch(`${base}/state`)).status, 403);
    const s1 = await (await fetch(`${base}/state?view=questions`, { headers: { 'x-spec-relay': '1' } })).json();
    assert.match(s1.version, /^[0-9a-f]{16}$/);
    server.go('progress');
    assert.equal((await (await fetch(`${base}/state?view=questions`, { headers: { 'x-spec-relay': '1' } })).json()).go, 'progress');
    assert.equal((await (await fetch(`${base}/state?view=progress`, { headers: { 'x-spec-relay': '1' } })).json()).go, null);
    // Answers: the page's header and Origin only.
    const body = JSON.stringify({ answers: [{ heading: 'Q1 外部のシステム：その1', choice: 'recommended' }] });
    assert.equal((await fetch(`${base}/answers`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status, 403);
    assert.equal((await fetch(`${base}/answers`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-spec-relay': '1', origin: 'http://evil.example' }, body })).status, 403);
    const ok = await (await fetch(`${base}/answers`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-spec-relay': '1' }, body })).json();
    assert.deepEqual(ok, { ok: true, count: 1 });
    assert.equal(asked.length, 1);
    assert.match(asked[0].prompt, /推奨どおり：段階4/);
    assert.match(asked[0].displayPrompt, /1 件/);
    // A file change shows as a new version; the canvas wrote nothing.
    const before = fs.readFileSync(path.join(dir, 'migration/survey/hearing.md'), 'utf8');
    write(dir, 'migration/survey/hearing.md', before.replace(/(### Q1[\s\S]*?\*\*答え\*\*：)（未回答）/, '$1推奨どおり：段階4'));
    const s2 = await (await fetch(`${base}/state?view=questions`, { headers: { 'x-spec-relay': '1' } })).json();
    assert.notEqual(s2.version, s1.version);
    assert.equal((await fetch(`${base}/answers`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-spec-relay': '1' }, body })).status, 409, 'a question answered meanwhile is not sent again');
  } finally { await server.close(); }
});

test('the extension wires the canvas to the session, one server per repository, and has no action that writes', async () => {
  const dir = repo();
  const other = repo();
  const stub = path.join(tempDir(), 'sdk.mjs');
  fs.writeFileSync(stub, `export class CanvasError extends Error { constructor(code, message) { super(message); this.code = code; } }
export const createCanvas = (o) => o;
export async function joinSession(config) { globalThis.__canvas = { config }; return { send: async () => {}, on() {} }; }\n`);
  const hooks = `export async function resolve(spec, ctx, next) { return spec === '@github/copilot-sdk/extension' ? { url: ${JSON.stringify(pathToFileURL(stub).href)}, shortCircuit: true } : next(spec, ctx); }`;
  register(`data:text/javascript,${encodeURIComponent(hooks)}`);
  process.env.SPEC_RELAY_CANVAS_TEST = '1';
  await import(pathToFileURL(path.join(KIT, 'com.github.copilot/extensions/spec-relay-canvas/extension.mjs')).href);
  const canvas = globalThis.__canvas.config.canvases[0];
  const sent = [];
  const session = { send: async (m) => { sent.push(m); } };
  const opened = [];
  try {
    assert.equal(canvas.id, 'spec-relay');
    assert.ok(!canvas.actions.some((a) => /write|answer|approve|save/i.test(a.name)), 'the agent has no action that writes');
    const action = (name) => canvas.actions.find((a) => a.name === name).handler;
    await assert.rejects(async () => action('open_progress')({ instanceId: 'i1', workingDirectory: dir, session }), /Open the spec-relay canvas first/);
    const [a, b] = await Promise.all([
      canvas.open({ instanceId: 'i1', input: { view: 'progress' }, workingDirectory: dir, session }),
      canvas.open({ instanceId: 'i2', input: {}, workingDirectory: dir, session }),
    ]);
    opened.push('i1', 'i2');
    assert.match(a.url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]+\/progress$/);
    assert.match(b.url, /\/questions$/);
    assert.equal(new URL(a.url).port, new URL(b.url).port);
    const c = await canvas.open({ instanceId: 'i3', input: {}, workingDirectory: other, session });
    opened.push('i3');
    assert.notEqual(new URL(c.url).port, new URL(a.url).port, 'another repository gets its own server');
    assert.deepEqual(await action('open_questions')({ instanceId: 'i1', workingDirectory: dir, session }), { ok: true, shown: 'questions' });
    assert.equal((await action('get_questions')({ instanceId: 'i1', workingDirectory: dir, session })).questions.filter((q) => q.open).length, 2);
    const base = b.url.replace(/\/questions$/, '');
    await fetch(`${base}/answers`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-spec-relay': '1' }, body: JSON.stringify({ answers: [{ heading: 'Q2 ログイン：その2', choice: 'recommended' }] }) });
    assert.equal(sent.at(-1).mode, 'enqueue');
    assert.match(sent.at(-1).prompt, /^\[canvas\] [\s\S]*Q2 ログイン：その2：推奨どおり：役割ごとのシード/);
    await canvas.onClose({ instanceId: 'i1' });
    assert.equal((await fetch(b.url)).status, 200, 'the server stays while a canvas is open on it');
    await canvas.onClose({ instanceId: 'i2' });
    opened.splice(0, 2);
    await assert.rejects(fetch(b.url), 'the server stops with the last canvas');
  } finally {
    for (const id of opened) await canvas.onClose({ instanceId: id });
  }
});
