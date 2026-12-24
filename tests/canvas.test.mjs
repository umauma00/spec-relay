import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { createRequire, register } from 'node:module';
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

// A request line as it is, for targets fetch and http.request would not send.
function rawLine(port, target) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(port), '127.0.0.1', () => socket.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`));
    let text = '';
    socket.on('data', (c) => { text += c; });
    socket.on('end', () => resolve(text));
    socket.on('error', reject);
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
  const key = (n) => questions(dir)[n].key;
  const r = answersPrompt(dir, [
    { key: key(0), choice: 'recommended' },
    { key: key(1), choice: 'other', text: '管理者は\nない' },
    { key: key(2), choice: 'other', text: '出荷から' },
    { key: key(0), choice: 'unknown' },
    { key: 'no such key', choice: 'recommended' },
    { index: 1, heading: 'Q2 ログイン：その2', choice: 'recommended' },
  ]);
  assert.equal(r.ok, true);
  assert.equal(r.count, 2);
  assert.match(r.prompt, /^\[canvas\] 質問に、本人が canvas で答えました/);
  assert.match(r.prompt, /調査や設計の承認ではなく/);
  assert.match(r.prompt, /^- Q1（hearing\.md「調査のあとの質問」の、（例）を除いて 1 番目）：推奨どおり（推奨の中身は hearing\.md から写す）$/m);
  assert.match(r.prompt, /^- Q2（hearing\.md「調査のあとの質問」の、（例）を除いて 2 番目）：本人のことば：管理者は ない$/m);
  assert.doesNotMatch(r.prompt, /Q3|Q9|段階4|外部のシステム：その1/, 'no text from the file but the short name');
  assert.match(answersPrompt(dir, [{ key: key(1), choice: 'unknown', text: '' }]).prompt, /Q2（[^：]+）：分からない$/m);
  assert.equal(answersPrompt(dir, [{ key: key(1), choice: 'other', text: ' ' }]).ok, false, 'an empty answer is no answer');
  // A question without a recommendation cannot be answered 「推奨どおり」.
  write(dir, 'migration/survey/hearing.md', fs.readFileSync(path.join(dir, 'migration/survey/hearing.md'), 'utf8').replace('- **推奨**：役割ごとのシード', '- **推奨**：'));
  assert.equal(answersPrompt(dir, [{ key: key(1), choice: 'recommended' }]).ok, false);
  assert.match(pageHtml(dir, 'questions'), /data-key="[0-9a-f]{16}" data-heading="Q2 ログイン：その2" data-default="other"/);
  assert.equal(answersPrompt(dir, []).ok, false);
  assert.equal(answersPrompt(dir, 'x').ok, false);
  // The target design's questions come after the survey's, numbered in their own file.
  write(dir, 'migration/design.md', `# 移行先の設計\n\n## 設計の質問\n${question(1, '本番の切り替え', '再ログイン')}`);
  const both = pageHtml(dir, 'questions');
  assert.match(both, /<span class="tag">移行先の設計<\/span><span class="tag">本番の切り替え<\/span>Q1 本番の切り替え：その1/);
  const d = answersPrompt(dir, [{ key: key(3), choice: 'recommended' }]);
  assert.match(d.prompt, /^- Q1（design\.md「設計の質問」の、（例）を除いて 1 番目）：推奨どおり（推奨の中身は design\.md から写す）$/m);
  // Questions that come up while the features are built (migration/questions.md) come last.
  write(dir, 'migration/questions.md', `# 進行中の質問\n\n## 進行中の質問\n${question(1, '元で確かめられない', '@手動').replace('### Q1', '### R1')}`);
  const all = pageHtml(dir, 'questions');
  assert.match(all, /<span class="tag">進行中<\/span><span class="tag">元で確かめられない<\/span>R1 元で確かめられない：その1/);
  const running = answersPrompt(dir, [{ key: key(4), choice: 'other', text: '自動で' }]);
  assert.match(running.prompt, /^- R1（questions\.md「進行中の質問」の、（例）を除いて 1 番目）：本人のことば：自動で$/m);
  // Open questions first; the answered ones are folded after them.
  const folded = all.indexOf('<details class="answered">');
  assert.ok(folded > all.indexOf('R1 元で確かめられない') && folded < all.indexOf('Q3 順番'), 'answered questions are folded after the open ones');
  assert.match(all, /<summary>答えたもの（1 件）<\/summary>/);
  // 推奨 なし (with a note) preselects 違う答え and says なし; the send button counts the recommended ones.
  write(dir, 'migration/questions.md', `# 進行中の質問\n\n## 進行中の質問\n${question(1, '元で確かめられない', 'なし（材料がない）').replace('### Q1', '### R1')}`);
  const none = pageHtml(dir, 'questions');
  assert.match(none, /data-heading="R1 元で確かめられない：その1" data-default="other"/);
  assert.match(none, /<dt>推奨<\/dt><dd>なし（材料がない）<\/dd>/);
  assert.match(none, /うち推奨どおり \{r\} 件/);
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
    // A request target that new URL() would throw on does not stop the server.
    for (const target of ['//', '*', 'http://[/']) assert.match(await rawLine(new URL(url).port, target), /^HTTP\/1\.1 (404|400)/, target);
    assert.equal((await fetch(url)).status, 200, 'still serving');
    const body = JSON.stringify({ answers: [{ key: questions(dir)[0].key, choice: 'recommended' }] });
    assert.equal((await fetch(`${base}/answers`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status, 403);
    assert.equal((await fetch(`${base}/answers`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-spec-relay': '1', origin: 'http://evil.example' }, body })).status, 403);
    const ok = await (await fetch(`${base}/answers`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-spec-relay': '1' }, body })).json();
    assert.deepEqual(ok, { ok: true, count: 1, accepted: [questions(dir)[0].key] });
    assert.equal(asked.length, 1);
    assert.match(asked[0].prompt, /Q1（[^：]+）：推奨どおり/);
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
  const hooks = `export async function resolve(spec, ctx, next) { return ['@github/copilot-sdk/extension', '@microsoft/copilot-sdk/extension'].includes(spec) ? { url: ${JSON.stringify(pathToFileURL(stub).href)}, shortCircuit: true } : next(spec, ctx); }`;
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
    // A broken questions.json is surfaced in both questionsHtml and get_questions.
    write(dir, 'migration/questions.json', '{ broken');
    const brokenHtml = pageHtml(dir, 'questions');
    assert.match(brokenHtml, /role="alert"/);
    assert.match(brokenHtml, /questions\.json is not JSON/);
    const brokenRes = await action('get_questions')({ instanceId: 'i1', workingDirectory: dir, session });
    assert.match((brokenRes.problems ?? []).join('\n'), /questions\.json is not JSON/);
    // A 5-digit question number is still captured in the prompt label.
    fs.rmSync(path.join(dir, 'migration/questions.json'));
    write(dir, 'migration/questions.md', `# 進行中の質問\n\n## 進行中の質問\n${question(10000, 'そのほか', '案').replace('### Q10000', '### R10000')}`);
    const fiveDigit = questions(dir).find((q) => q.heading.startsWith('R10000'));
    const fivePrompt = answersPrompt(dir, [{ key: fiveDigit.key, choice: 'recommended' }]);
    assert.equal(fivePrompt.ok, true);
    assert.match(fivePrompt.prompt, /^- R10000（questions\.md「進行中の質問」/m);
    const base = b.url.replace(/\/questions$/, '');
    await fetch(`${base}/answers`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-spec-relay': '1' }, body: JSON.stringify({ answers: [{ key: questions(dir)[1].key, choice: 'recommended' }] }) });
    assert.equal(sent.at(-1).mode, 'enqueue');
    assert.match(sent.at(-1).prompt, /^\[canvas\] [\s\S]*Q2（[^：]+）：推奨どおり/);
    // A session started in a subfolder finds the repository above it.
    fs.mkdirSync(path.join(dir, 'src', 'deep'), { recursive: true });
    const d = await canvas.open({ instanceId: 'i4', input: {}, workingDirectory: path.join(dir, 'src', 'deep'), session });
    opened.push('i4');
    assert.equal(new URL(d.url).port, new URL(b.url).port);
    await canvas.onClose({ instanceId: 'i4' });
    opened.pop();
    await canvas.onClose({ instanceId: 'i1' });
    assert.equal((await fetch(b.url)).status, 200, 'the server stays while a canvas is open on it');
    await canvas.onClose({ instanceId: 'i2' });
    opened.splice(0, 2);
    await assert.rejects(fetch(b.url), 'the server stops with the last canvas');
  } finally {
    for (const id of opened) await canvas.onClose({ instanceId: id });
  }
});

test('進み具合には status の受入状態を表示する', () => {
  const root = repo();
  const data = state(root, { fresh: true });
  assert.equal(data.acceptance.label, '仕上げ前');
  assert.equal(data.accepted, false);
  assert.match(pageHtml(root, 'progress'), /<th>受入<\/th><td>仕上げ前<\/td>/);
});

test('an answer never lands on a question or a recommendation the person has not seen, and one that was sent stays marked', async () => {
  const dir = repo();
  const HEARING = 'migration/survey/hearing.md';
  const edit = (f) => write(dir, HEARING, f(fs.readFileSync(path.join(dir, HEARING), 'utf8')));
  const sent = [];
  let down = false;
  const server = await startServer({ root: dir, ask: async (m) => { if (down) throw new Error('no session'); sent.push(m.prompt); } });
  try {
    const url = server.url('questions');
    const post = async (answers) => { const r = await fetch(url.replace(/questions$/, 'answers'), { method: 'POST', headers: { 'content-type': 'application/json', 'x-spec-relay': '1' }, body: JSON.stringify({ answers }) }); return { status: r.status, ...(await r.json()) }; };
    const seen = questions(dir);
    // The recommendation changes under the same heading while the page is open.
    edit((t) => t.replace('**推奨**：段階4', '**推奨**：段階1'));
    assert.equal((await post([{ key: seen[0].key, choice: 'recommended' }])).status, 409);
    // A question put before it does not matter.
    edit((t) => t.replace('### Q1 ', `${question(9, 'そのほか', '案').trim()}\n\n### Q1 `));
    const typed = await post([{ key: seen[0].key, choice: 'recommended' }, { key: seen[1].key, choice: 'other', text: '長い<b>説明' }]);
    assert.deepEqual([typed.status, typed.count, typed.accepted], [200, 1, [seen[1].key]]);
    assert.match(sent.at(-1), /^- Q2（hearing\.md「調査のあとの質問」の、（例）を除いて 3 番目）：本人のことば：長い<b>説明$/m);
    // Opened again before the file holds the answer: said, and nothing is chosen.
    const card = async () => (await (await fetch(url)).text()).split('<section ').find((c) => c.includes('Q2 ログイン'));
    assert.match(await card(), /data-default=""/);
    assert.match(await card(), /送信済み：長い&lt;b&gt;説明/);
    assert.doesNotMatch(await card(), / checked/);
    // Answered again on purpose: the chat is told which one counts. A failed send changes nothing.
    down = true;
    assert.equal((await post([{ key: seen[1].key, choice: 'unknown' }])).status, 502);
    assert.match(await card(), /送信済み：長い/);
    down = false;
    await post([{ key: seen[1].key, choice: 'recommended' }]);
    assert.match(sent.at(-1), /Q2（[^：]+）：推奨どおり（[^）]+）（答え直し。/);
    assert.match(await card(), /送信済み：推奨どおり/);
    // Written into the file, then opened again: it asks anew.
    edit((t) => t.replace(/(### Q2[\s\S]*?\*\*答え\*\*：)（未回答）/, '$1推奨どおり：役割ごとのシード'));
    await fetch(url);
    edit((t) => t.replace('推奨どおり：役割ごとのシード', '（未回答）'));
    assert.match(await card(), /value="recommended" checked/);
  } finally { await server.close(); }
});

test('in a browser: what the person wrote stays when the questions change, and a sent answer is shown as sent', { skip: process.env.SPEC_RELAY_E2E_REAL !== '1' && 'set SPEC_RELAY_E2E_REAL=1 to run a real browser', timeout: 120000 }, async () => {
  const dir = repo();
  const HEARING = 'migration/survey/hearing.md';
  const edit = (f) => write(dir, HEARING, f(fs.readFileSync(path.join(dir, HEARING), 'utf8')));
  const { chromium } = createRequire(path.join(KIT, 'templates/bdd/package.json'))('@playwright/test');
  const executablePath = process.env.SPEC_RELAY_E2E_EXECUTABLE;
  const browser = await chromium.launch(executablePath ? { executablePath } : { channel: process.env.SPEC_RELAY_E2E_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined) });
  const sent = [];
  const server = await startServer({ root: dir, ask: async (m) => { sent.push(m.prompt); } });
  try {
    const page = await browser.newPage();
    await page.goto(server.url('questions'));
    const q = (name) => page.locator('.q', { hasText: name });
    await q('Q1 ').getByLabel('違う答え').check();
    await q('Q1 ').locator('textarea').fill('検証環境がある');
    await q('Q2 ').getByLabel('分からない').check();
    await q('Q2 ').locator('textarea').fill('田中さん');
    // Q1's recommendation changes: Q2 goes out, the words for Q1 stay and it says why.
    edit((t) => t.replace('**推奨**：段階4', '**推奨**：段階1'));
    assert.equal(await page.getByText('変わりました').count(), 0);
    await page.click('#send');
    await page.getByText('1 件は、質問か推奨が変わったか').waitFor();
    assert.equal(sent.length, 1);
    assert.doesNotMatch(sent[0], /Q1/);
    await q('Q2 ').getByText('送信済み：分からない（田中さん）').waitFor();
    assert.equal(await q('Q2 ').locator('input:checked').count(), 0);
    assert.equal(await q('Q1 ').locator('textarea').inputValue(), '検証環境がある');
    await q('Q1 ').getByText('この質問か推奨が変わりました').waitFor();
    // Nothing is chosen for the changed question, also after another reload.
    await page.reload();
    await q('Q1 ').getByText('この質問か推奨が変わりました').waitFor();
    assert.equal(await q('Q1 ').locator('input:checked').count(), 0);
    assert.equal(await page.locator('#send').isDisabled(), true);
    await q('Q1 ').getByLabel('違う答え').check();
    await page.click('#send');
    await q('Q1 ').getByText('送信済み：検証環境がある').waitFor();
    assert.match(sent[1], /Q1（[^：]+）：本人のことば：検証環境がある$/m);
    assert.equal(await page.locator('#send').isDisabled(), true);
    // The other page and back: what was chosen is still there.
    await q('Q1 ').getByLabel('分からない').check();
    await page.getByRole('link', { name: '進み具合' }).click();
    await page.getByRole('link', { name: '質問' }).click();
    assert.equal(await q('Q1 ').getByLabel('分からない').isChecked(), true);
    // Words for a question answered meanwhile stay until the person closes them.
    await q('Q1 ').getByLabel('分からない').check();
    await q('Q1 ').locator('textarea').fill('やはり佐藤さん');
    edit((t) => t.replace(/(### Q1[\s\S]*?\*\*答え\*\*：)（未回答）/, '$1検証環境がある'));
    await page.reload();
    await page.reload();
    await page.getByText('送らなかった文：').getByText('やはり佐藤さん').or(page.getByText('やはり佐藤さん')).first().waitFor();
    await page.getByRole('button', { name: '閉じる' }).click();
    await page.reload();
    assert.equal(await page.getByText('やはり佐藤さん').count(), 0);
    // A recommendation nobody has read yet is not chosen for them after a refused send.
    write(dir, HEARING, fs.readFileSync(path.join(repo(), HEARING), 'utf8'));
    await page.goto(server.url('progress'));
    await page.goto(server.url('questions'));
    await q('Q2 ').getByLabel('違う答え').check();
    edit((t) => t.replace('**推奨**：段階4', '**推奨**：段階2'));
    await q('Q1 ').getByLabel('推奨どおり').check();
    await page.click('#send');
    await q('Q1 ').getByText('この質問か推奨が変わりました').waitFor();
    assert.equal(await q('Q1 ').locator('input:checked').count(), 0);
  } finally { await browser.close(); await server.close(); }
});
