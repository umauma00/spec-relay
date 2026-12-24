#!/usr/bin/env node
// The spec-relay canvas (optional, mainly for the Copilot app): two pages next to
// the chat, read from the repository's files.
// - 質問: the questions of migration/survey/hearing.md 「調査のあとの質問」,
//   migration/design.md 「設計の質問」 and migration/questions.md 「進行中の質問」, with
//   the evidence and the recommendation, the open ones first. The person picks 推奨どおり, writes another
//   answer or 分からない, and sends them: the canvas passes them to the chat as one
//   message starting with "[canvas]". It writes no file: the orchestrator writes
//   the answers into those files, as with answers typed in the chat.
// - 進み具合: what `bdd.mjs status` says (approvals, each feature, what comes next).
//
// This file holds everything but the Copilot SDK: the extension
// (com.github.copilot/extensions/spec-relay-canvas/extension.mjs) only wires it to
// joinSession. Run it alone to see the pages in a browser (answers are printed):
//
//   node canvas.mjs [--root DIR]
//
// It listens on 127.0.0.1 only, every path starts with a random token, the Host
// header must be the server's own, answers must come from its own page (a custom
// header and, when sent, the same Origin), and the page runs only the script this
// server marked with a fresh nonce.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { status, hearingQuestions, designQuestions, runningQuestionsFrom, hasRecommendation, noAdvice } from './bdd.mjs';
import { QUESTIONS_JSON, isOpenQuestion } from './questions.mjs';
import { readConfig } from './config.mjs';
import { esc, invokedDirectly } from './util.mjs';

export const HEARING = 'migration/survey/hearing.md';
export const DESIGN = 'migration/design.md';
export const RUNNING = 'migration/questions.md';
// Where questions are, in the order the page shows them.
const SOURCES = [
  { file: HEARING, name: 'hearing.md', section: '調査のあとの質問', step: '調査', read: hearingQuestions },
  { file: DESIGN, name: 'design.md', section: '設計の質問', step: '移行先の設計', read: designQuestions },
  { file: RUNNING, name: 'questions.md', section: '進行中の質問', step: '進行中', read: null },
];
export const VIEWS = ['questions', 'progress'];
const MAX_BODY = 200_000;
const MAX_ANSWER = 2000;

// `code` spans of the survey's Markdown, the rest as text.
const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');
const readText = (root, rel) => { try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return null; } };

// The questions as the page shows them, numbered by position (the heading names them in the answers).
// Each carries its file and its place there, counted without the （例） questions, and a key: a hash of
// everything the person reads before answering. An answer names the key, so that it never lands on
// another question or on a recommendation the person has not seen.
export function questions(root, running = runningQuestionsFrom(root)) {
  // The running questions come from questions.json when it is there (its
  // structured fields are the record; questions.md is its view).
  const all = SOURCES.flatMap((src) => ((src.read ? src.read(readText(root, src.file)) : running.questions) ?? []).filter((q) => !q.example).map((q, n) => ({ ...q, source: src.read ? src : { ...src, json: running.source === 'json' }, n })));
  const same = new Map();
  return all.map((q, i) => {
    const text = JSON.stringify([q.source.file, q.id, q.heading, q.category, q.question, q.evidence, q.recommendation, q.recommendationKind, q.reason, q.searched]);
    const n = same.get(text) ?? 0;
    same.set(text, n + 1);
    return { ...q, index: i, open: isOpenQuestion(q), key: crypto.createHash('sha256').update(`${n}\n${text}`).digest('hex').slice(0, 16) };
  });
}

const STEP_JA = { survey: '調査', design: '移行先の設計' };
const NEXT_JA = Object.assign(Object.create(null), {
  'answer questions': '未回答の質問を確認する',
  'check records': '記録の問題を確認する',
  'rerun old': '元のシステムで再実行する',
  'rerun new': '新しいシステムで再実行する',
  done: '自動検査完了',
  'write the scenarios': 'シナリオを書く',
  agree: '合意を記録する',
  'answer the review (change scenarios, or ask again)': 'レビューの回答に対応する',
  'review: make the page and send it': 'レビューのページを作って送る',
  'implement, run on the new system, then review the new code (reviewer)': '新しいシステムを作って実行し、新しいコードをレビューする',
  'run on the old system until every scenario passes': '元のシステムで全シナリオを通す',
  'check the scenarios against the code (checker) and as a reader (reviewer), then run on the old system until every scenario passes': 'コードとの照合と読み手の目でのレビューをしてから、元のシステムで実行する',
});
const REASON_JA = new Map(Object.entries({
  'answer-objection': '異論を確認し、レビューに対応する',
  'answer-conflict': '同じ日時の回答が競合。回答者に確認する',
  'missing-unresolved': '「書かれていない動き」の処置を決める',
  'findings-changed': '指摘と処置を確認して再合意する',
  'review-tests-changed': 'テストの差を確認し、再レビューまたは再合意する',
  'agreement-tests-changed': '合意後のテスト変更を確認して再合意する',
  'old-tests-changed': 'テストが変わったため元のシステムで再実行する',
  'new-files-changed': '新側専用ファイルが変わったため新しいシステムで再実行する',
  'record-invalid': '記録の整合性を確認して復元する',
  'tests-invalid': 'テストの構成を修正する',
  'scenario-changed': '変更したシナリオを再レビューする',
  'scenario-removed': '削除したシナリオを確認して再合意する',
}));
const rowNext = row => REASON_JA.get(row.reasons?.[0]?.code) ?? NEXT_JA[row.next] ?? row.next;
// What `status` says comes next, in the person's words.
function nextJa(next, rows, reason, acceptance) {
  if (acceptance && /^finish(ed)?:/.test(next)) return acceptance.label;
  if (reason) {
    const row = rows.find(r => r.id === reason.feature);
    if (row) return `機能 ${row.id}（${row.name}）：${rowNext(row)}`;
  }
  if (!next) return '-';
  if (NEXT_JA[next]) return NEXT_JA[next];
  if (next.startsWith('survey: fill')) return '調査：コードを読み、調査のあとの質問にまとめて答えてもらい、調査を承認してもらう';
  if (next.startsWith('survey: changed')) return '調査：承認の後に変わったので、変わった所を読んで承認し直してもらう';
  if (next.startsWith('target design: fill')) return '移行先の設計：design.md を書き（元の動きはそのまま、人が決めることは設計の質問でまとめて聞く）、承認してもらう';
  if (next.startsWith('target design:')) return '移行先の設計：承認の後に変わったので、読んで承認し直してもらう';
  const row = rows.find((r) => r.id === next);
  return row ? `機能 ${row.id}（${row.name}）：${row.done ? '完了' : rowNext(row)}` : next;
}
const OLD_JA = { runs: '動かせる', partly: '一部だけ動かせる', none: '動かせない', unknown: 'まだ分からない' };

// Everything the page shows, as data: also the version the page polls to know when to reload.
// Kept for a moment per repository, so several panels polling cost one status(); a change to the
// files people and the orchestrator write (the questions, the plan, the approvals) shows at once.
const cache = new Map();
// What the person sent and no file holds yet, per repository: question key -> what the page says of it.
// Kept beside the servers, so that a page (or a canvas) opened again does not ask as if nothing was sent.
const sentAnswers = new Map();
const sentOf = (root) => { if (!sentAnswers.has(root)) sentAnswers.set(root, new Map()); return sentAnswers.get(root); };
const WATCHED = [HEARING, DESIGN, RUNNING, QUESTIONS_JSON, 'migration/plan.md', 'migration/approvals.json', 'migration/kit.json'];
const fingerprint = (root) => WATCHED.map((rel) => { try { const s = fs.statSync(path.join(root, rel)); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } }).join('|');
export function state(root, { fresh = false } = {}) {
  const hit = cache.get(root);
  const print = fingerprint(root);
  if (!fresh && hit && hit.print === print && Date.now() - hit.at < 2500) return hit.data;
  const data = computeState(root);
  cache.set(root, { at: Date.now(), print, data });
  return data;
}
function computeState(root) {
  let st = null;
  let problem = null;
  try { st = status(root); } catch (error) { problem = String(error?.message ?? error); }
  const running = runningQuestionsFrom(root);
  const qs = questions(root, running);
  // Its answer is in the file now: opened again later, the question asks anew.
  const sent = sentOf(root);
  for (const q of qs) if (!q.open) sent.delete(q.key);
  const allProblems = [...new Set([...(st?.problems ?? []), ...running.problems, ...(problem ? [problem] : [])])];
  const data = {
    hasKit: fs.existsSync(path.join(root, 'migration', 'kit.json')),
    hasQuestionsJson: running.source === 'json',
    questions: qs.map(({ index, key, id, heading, category, question, evidence, recommendation, recommendationKind, reason, rule, searched, answer, answerState, open, source }) => ({
      index,
      key,
      ...(sent.has(key) ? { sent: sent.get(key) } : {}),
      ...(id !== undefined ? { id } : {}),
      heading,
      category,
      question,
      evidence,
      recommendation,
      ...(recommendationKind !== undefined ? { recommendationKind } : {}),
      reason,
      ...(rule !== undefined ? { rule } : {}),
      searched,
      answer: open ? null : answer,
      ...(answerState !== undefined ? { answerState } : {}),
      open,
      step: source.step,
      ...(source.json ? { sourceJson: true } : {}),
    })),
    oldSystem: st?.oldSystem ?? 'unknown',
    steps: st ? Object.fromEntries(Object.entries(st.steps).map(([k, v]) => [k, { approved: v.approved, changed: v.changed.length > 0 }])) : {},
    rows: (st?.rows ?? []).map(({ id, name, order, written, old, answered, agreed, new: nw, done, next, reasons, manualPending, unapprovedDifferences, noAutomatic }) => ({ reasons, manualPending, unapprovedDifferences, noAutomatic, id, name, order, written, old: old ?? '-', answered: answered ?? '-', agreed: agreed ?? 'no', new: nw ?? '-', done, next })),
    buildId: st?.buildId, acceptance: st?.acceptance, manualPending: st?.manualPending, accepted: st?.accepted, automaticDone: st?.automaticDone,
    next: st?.next ?? null, nextReason: st?.nextReason,
    problems: [...new Set([...allProblems, ...(st?.finishProblems ?? [])])].slice(0, 20),
    questionProblems: running.problems.slice(0, 20),
  };
  return { ...data, version: crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 16) };
}

// A short name for a question in the chat: q.id when structured JSON gave one,
// else the leading Q/D/R number (any digit count) in its heading.
const label = (q) => (typeof q.id === 'string' && q.id ? q.id : null) ?? q.heading.match(/^[QDR]\d+(?!\d)/)?.[0] ?? '番号のない質問';

// The chat message for the answers the person sent: [{ key, choice: 'recommended'|'other'|'unknown', text }].
// Only questions still open and still as the person read them are passed on, matched by key; one of `sent`
// (key -> what was sent before) is marked as answered again. The message carries no text from
// the file (the analysts wrote it from code nobody vouches for): only the question's short name and the
// person's own words; the orchestrator reads the recommendation from the file itself.
export function answersPrompt(root, answers, sent = new Map()) {
  if (!Array.isArray(answers) || !answers.length) return { ok: false, problem: 'no answers' };
  const all = new Map(questions(root).map((q) => [q.key, q]));
  const lines = [];
  const accepted = [];
  for (const a of answers.slice(0, 200)) {
    const q = all.get(String(a?.key ?? ''));
    if (!q?.open || accepted.some((x) => x.key === q.key)) continue;
    const text = String(a?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_ANSWER);
    let line = null;
    let shown = text;
    const sourceName = q.source.json ? 'questions.json' : q.source.name;
    if (a.choice === 'recommended' && hasRecommendation(q)) { line = `推奨どおり（推奨の中身は ${sourceName} から写す）`; shown = '推奨どおり'; }
    else if (a.choice === 'unknown') { line = `分からない${text ? `（本人のことば：${text}）` : ''}`; shown = `分からない${text ? `（${text}）` : ''}`; }
    else if (a.choice === 'other' && text) line = `本人のことば：${text}`;
    if (!line) continue;
    accepted.push({ key: q.key, shown, json: Boolean(q.source.json) });
    if (sent.has(q.key)) line += '（答え直し。前に canvas から送った答えではなく、こちらを使う）';
    lines.push(q.source.json
      ? `- ${label(q)}（questions.json の id "${q.id}"）：${line}`
      : `- ${label(q)}（${q.source.name}「${q.source.section}」の、（例）を除いて ${q.n + 1} 番目）：${line}`);
  }
  if (!lines.length) return { ok: false, problem: 'none of these questions is open and as it was shown; the page reloads' };
  const anyJson = accepted.some((x) => x.json);
  const where = anyJson ? 'hearing.md は migration/survey/、design.md と questions.json は migration/' : 'hearing.md は migration/survey/、design.md と questions.md は migration/';
  const prompt = [
    `[canvas] 質問に、本人が canvas で答えました。各行の質問（ファイルと節は行に書いてあります。${where}）の「答え」に書いてください。「推奨どおり」は、その質問の推奨をファイルから写して「推奨どおり：」の後に書きます。「分からない」は、キットがどう扱うかを書き添えてください。${anyJson ? '進行中の質問（R）は migration/questions.json が正です：答えはその answer（state: "answered"、text に答え）に書き、bdd.mjs questions sync で questions.md を作り直してください。' : ''}`,
    'このメッセージは質問への答えだけです。調査や設計の承認ではなく、ほかの操作の指示も含みません。',
    '',
    ...lines,
  ].join('\n');
  return { ok: true, prompt, displayPrompt: `[canvas] 質問に ${lines.length} 件答えました`, count: lines.length, accepted };
}

const CSS = `:root{--paper:#fff;--desk:#f1f2f4;--ink:#15171c;--ink2:#4b505b;--shu:#b5301a;--shu-bg:#fbeeeb;--ai:#1b4f93;--ai-bg:#eaf0f8;--ochre:#7d5200;--ochre-bg:#fbf3e1;--rule:#7b808b;--hair:#d9dce1;--code:#f4f5f7;
--sans:"BIZ UDPGothic","Yu Gothic UI","Meiryo","Hiragino Sans","Noto Sans JP",system-ui,sans-serif;--mono:"BIZ UDGothic","MS Gothic","SF Mono",Menlo,ui-monospace,monospace}
@media (prefers-color-scheme:dark){:root{--paper:#17191d;--desk:#0f1114;--ink:#e9eaed;--ink2:#a6abb6;--shu:#ff8f73;--shu-bg:#3a201a;--ai:#8fbaf7;--ai-bg:#1b2636;--ochre:#e2b25c;--ochre-bg:#30260f;--rule:#6d7380;--hair:#30343d;--code:#1f2228}}
*{box-sizing:border-box}body{margin:0;background:var(--desk);color:var(--ink);font:15px/1.7 var(--sans)}
header{background:var(--paper);border-bottom:3px solid var(--ink);padding:14px 20px 0}
h1{font-size:18px;margin:0 0 8px}nav{display:flex;gap:4px}
nav a{padding:6px 14px;border:1px solid var(--hair);border-bottom:0;border-radius:6px 6px 0 0;color:var(--ink2);text-decoration:none;background:var(--desk)}
nav a[aria-current=page]{background:var(--paper);color:var(--ink);font-weight:700;border-color:var(--ink)}
main{padding:16px 20px 96px;max-width:60em}
.lead{color:var(--ink2);margin:0 0 12px}
.q{background:var(--paper);border:1px solid var(--hair);border-left:4px solid var(--shu);border-radius:6px;padding:12px 16px;margin:0 0 12px}
.q.done{border-left-color:var(--rule);opacity:.85}
.q h2{font-size:16px;margin:0 0 6px}.tag{display:inline-block;font-size:12px;padding:0 8px;border-radius:10px;background:var(--ai-bg);color:var(--ai);margin-right:6px}
dl{margin:0;display:grid;grid-template-columns:5.5em 1fr;gap:2px 10px}dt{color:var(--ink2);font-size:13px}dd{margin:0}
.rec{background:var(--ochre-bg);border-radius:4px;padding:0 6px}
code{font-family:var(--mono);background:var(--code);padding:0 4px;border-radius:3px;font-size:.92em}
fieldset{border:0;margin:8px 0 0;padding:0;display:flex;flex-wrap:wrap;gap:6px 16px}
textarea{width:100%;min-height:3.2em;font:15px var(--sans);margin-top:6px;padding:6px;border:1px solid var(--rule);border-radius:4px;background:var(--paper);color:var(--ink)}
.bar{position:fixed;left:0;right:0;bottom:0;background:var(--paper);border-top:1px solid var(--rule);padding:10px 20px;display:flex;gap:12px;align-items:center}
button{font:600 15px var(--sans);padding:8px 16px;border-radius:6px;border:1px solid var(--ai);background:var(--ai);color:#fff;cursor:pointer}
button:disabled{opacity:.5;cursor:default}#msg{color:var(--ink2)}
table{border-collapse:collapse;background:var(--paper);width:100%;font-size:14px}th,td{border:1px solid var(--hair);padding:4px 8px;text-align:left}th{background:var(--desk)}tbody th{white-space:nowrap;width:1%}
.note{background:var(--ai-bg);border-radius:4px;padding:4px 10px;margin:8px 0}.ok{color:var(--ai)}.warn{color:var(--shu)}.gone{background:var(--shu-bg);color:var(--shu);padding:8px 20px;display:none}`;

// Runs in the page: choices, sending the answers, reloading when the files change (never over what
// the person changed and has not sent), and moving to the page the agent asked for.
const SCRIPT = `(() => {
const body = document.body; const token = body.dataset.token; const version = body.dataset.version; const view = body.dataset.view;
const msg = document.getElementById('msg'); const send = document.getElementById('send');
const cards = () => [...document.querySelectorAll('.q[data-open]')];
// The folded answered questions stay as the person left them across the reloads.
const folded = document.querySelector('details.answered');
const foldKey = 'spec-relay-answered-' + token;
if (folded && cards().length) { try { const kept = sessionStorage.getItem(foldKey); if (kept) folded.open = kept === '1'; folded.addEventListener('toggle', () => { try { sessionStorage.setItem(foldKey, folded.open ? '1' : '0'); } catch { /* no storage */ } }); } catch { /* no storage */ } }
const choice = (q) => q.querySelector('input[type=radio]:checked')?.value ?? '';
const ready = (q) => { const c = choice(q); return c && (c !== 'other' || q.querySelector('textarea').value.trim()); };
// Changed from what the page started with and not sent yet.
const changed = (q) => !q.dataset.sent && (choice(q) !== q.dataset.default || q.querySelector('textarea').value.trim() !== '');
const dirty = () => cards().some(changed);
const showText = (q) => { const t = q.querySelector('textarea'); t.hidden = choice(q) === 'recommended' || (choice(q) === '' && !t.value.trim()); };
// What the person chose and wrote and has not sent, kept over a reload. One whose question changed
// meanwhile keeps only the words, and nothing is chosen: the choice was about another text.
// Words whose question is gone or answered stay in a note until the person closes it.
const draftKey = 'spec-relay-drafts-' + token; const noteKey = 'spec-relay-note-' + token; const lostKey = 'spec-relay-lost-' + token;
const keepDrafts = (note = '') => { if (view !== 'questions') return false; try { sessionStorage.setItem(draftKey, JSON.stringify(cards().filter((q) => changed(q) || q.dataset.moved === '1').map((q) => ({ key: q.dataset.key, heading: q.dataset.heading, choice: choice(q), text: q.querySelector('textarea').value, moved: q.dataset.moved === '1' })))); sessionStorage.setItem(noteKey, note); return true; } catch { return false; } };
if (view === 'questions') try {
  const drafts = JSON.parse(sessionStorage.getItem(draftKey) ?? '[]'); const lost = JSON.parse(sessionStorage.getItem(lostKey) ?? '[]'); const lostBefore = lost.length;
  for (const d of drafts) {
    const same = cards().find((q) => q.dataset.key === d.key); const q = same ?? cards().find((c) => c.dataset.heading === d.heading);
    if (!q) { if (d.text.trim()) lost.push(d.heading + '：' + d.text); continue; }
    const moved = !same || d.moved;
    q.querySelectorAll('input[type=radio]').forEach((x) => { x.checked = !moved && x.value === d.choice; });
    q.querySelector('textarea').value = d.text; showText(q);
    if (moved) { q.dataset.moved = '1'; const p = document.createElement('p'); p.className = 'warn'; p.textContent = '答えている間に、この質問か推奨が変わりました。読み直して、選び直してください。'; q.querySelector('dl').before(p); }
  }
  const show = (text) => { const p = document.createElement('p'); p.className = 'note'; p.setAttribute('role', 'status'); p.textContent = text; document.querySelector('main').prepend(p); return p; };
  if (lost.length) {
    if (lost.length > lostBefore) sessionStorage.setItem(lostKey, JSON.stringify(lost));
    const p = show('質問がなくなったか、答えが書かれたため、送らなかった文：' + lost.join(' ／ ') + ' ');
    const close = document.createElement('button'); close.type = 'button'; close.textContent = '閉じる'; close.addEventListener('click', () => { sessionStorage.removeItem(lostKey); p.remove(); }); p.append(close);
  }
  const note = sessionStorage.getItem(noteKey); if (note) show(note);
  keepDrafts();
} catch { /* no storage */ }
let busy = false;
const update = () => { if (!send) return; const going = cards().filter((q) => !q.dataset.sent && ready(q)); const n = going.length; const r = going.filter((q) => choice(q) === 'recommended').length; send.disabled = busy || n === 0; send.textContent = n ? send.dataset.label.replace('{n}', n).replace('{r}', r) : send.dataset.none; };
document.addEventListener('change', (e) => { const q = e.target.closest('.q'); if (q && e.target.type === 'radio') { delete q.dataset.moved; showText(q); } keepDrafts(); update(); });
document.addEventListener('input', () => { keepDrafts(); update(); }); update();
if (send) send.addEventListener('click', async () => {
  const picked = cards().filter((q) => !q.dataset.sent && ready(q));
  if (!picked.length) return; busy = true; send.disabled = true; msg.textContent = '送っています…';
  try {
    const r = await fetch('/' + token + '/answers', { method: 'POST', headers: { 'content-type': 'application/json', 'x-spec-relay': '1' }, body: JSON.stringify({ answers: picked.map((q) => ({ key: q.dataset.key, choice: choice(q), text: q.querySelector('textarea').value })) }) });
    const j = await r.json();
    if (j.ok) {
      const took = new Set(j.accepted); const left = picked.filter((q) => !took.has(q.dataset.key));
      for (const q of picked) if (took.has(q.dataset.key)) { q.dataset.sent = '1'; q.querySelectorAll('input,textarea').forEach((x) => { x.disabled = true; }); } else q.dataset.moved = '1';
      const note = 'チャットに送りました（' + j.count + ' 件）。AI がファイルに書くと、この画面も変わります。' + (left.length ? ' ' + left.length + ' 件は、質問か推奨が変わったか、答えが書かれていたため送っていません。' : '');
      if (keepDrafts(note)) { location.reload(); return; }
      msg.textContent = note;
    }
    else if (r.status === 409) {
      for (const q of picked) q.dataset.moved = '1';
      const note = '送っていません。画面を開いた後に、質問か推奨が変わったか、答えが書かれていました。読み直して、もう一度選んでください。';
      if (keepDrafts(note)) { location.reload(); return; }
      msg.textContent = note;
    }
    else msg.textContent = '送れませんでした：' + j.problem;
  } catch { msg.textContent = '送れませんでした。'; }
  busy = false; update();
});
let failures = 0;
const poll = async () => {
  if (document.hidden) { setTimeout(poll, 3000); return; }
  try {
    const r = await fetch('/' + token + '/state?view=' + view, { headers: { 'x-spec-relay': '1' } });
    if (!r.ok) throw new Error(String(r.status));
    const j = await r.json(); failures = 0; document.querySelector('.gone').style.display = 'none';
    if (!busy && !dirty()) { if (j.go && j.go !== view) { location.href = '/' + token + '/' + j.go; return; } if (j.version !== version) { location.reload(); return; } }
    else if (!busy && j.version !== version) msg.textContent = 'この間に質問か答えが変わりました。送ると、変わった質問だけが残ります。';
  } catch { failures += 1; if (failures >= 5) document.querySelector('.gone').style.display = 'block'; }
  setTimeout(poll, failures ? Math.min(30000, 3000 * 2 ** failures) : 3000);
};
setTimeout(poll, 3000);
})();`;

function questionsHtml(data) {
  const problemsHtml = data.questionProblems?.length
    ? `<div class="warn" role="alert"><h2>問題</h2><ul>${data.questionProblems.map((p) => `<li>${inline(p)}</li>`).join('')}</ul></div>`
    : '';
  if (!data.questions.length) return `${problemsHtml}<p class="lead">まだ質問はありません。調査、移行先の設計、機能を作る間に、コードを探しても決まらなかったことが、根拠と推奨つきでここに出ます。</p>`;
  const open = data.questions.filter((q) => q.open).length;
  const sent = data.questions.filter((q) => q.open && q.sent).length;
  // Nothing is chosen beforehand for a question whose answer was sent: sending again takes a choice.
  const first = (q) => (q.sent ? '' : hasRecommendation(q) ? 'recommended' : 'other');
  const pick = (q, value, text) => `<label><input type="radio" name="a${q.index}" value="${value}"${first(q) === value ? ' checked' : ''}> ${text}</label>`;
  const card = (q) => `<section class="q${q.open ? '' : ' done'}"${q.open ? ` data-open data-key="${q.key}" data-heading="${esc(q.heading)}" data-default="${first(q)}"` : ''}>
<h2><span class="tag">${esc(q.step)}</span>${q.category ? `<span class="tag">${esc(q.category)}</span>` : ''}${inline(q.heading)}</h2>
<dl>${q.question ? `<dt>質問</dt><dd>${inline(q.question)}</dd>` : ''}${q.evidence ? `<dt>根拠</dt><dd>${inline(q.evidence)}</dd>` : ''}${hasRecommendation(q) ? `<dt>推奨</dt><dd><span class="rec">${inline(q.recommendation)}</span></dd>` : (noAdvice(q) ? `<dt>推奨</dt><dd>${inline(q.recommendation)}</dd>` : `<dt>推奨</dt><dd>（未記入）</dd>`)}${q.reason ? `<dt>理由</dt><dd>${inline(q.reason)}</dd>` : ''}${q.searched ? `<dt>探したこと</dt><dd>${inline(q.searched)}</dd>` : ''}${q.open ? '' : `<dt>答え</dt><dd>${inline(q.answer)}</dd>`}</dl>
${q.open && q.sent ? `<p class="note">送信済み：${esc(q.sent)}<br>AI がファイルに書くのを待っています。変えるときだけ、選び直して送ってください。</p>` : ''}
${q.open ? `<fieldset><legend hidden>答え</legend>${hasRecommendation(q) ? pick(q, 'recommended', '推奨どおり') : ''}${pick(q, 'other', '違う答え')}${pick(q, 'unknown', '分からない')}</fieldset><textarea maxlength="${MAX_ANSWER}" placeholder="違う答え、または分からないときは分かる人や時期（任意）"${first(q) === 'other' ? '' : ' hidden'}></textarea>` : ''}
</section>`;
  const targets = data.hasQuestionsJson ? 'hearing.md・design.md・questions.json（sync で questions.md に反映）' : 'hearing.md・design.md・questions.md';
  return `${problemsHtml}<p class="lead">コードと設定を探しても決まらず、人にしか決められないことです。${open ? `未回答 ${open} 件${sent ? `（うち ${sent} 件は送信済み）` : ''}。推奨のままでよいものはそのまま、違うものだけ選び直して「チャットに送る」を押してください。` : 'すべて答えが書かれています。'}送った答えは AI が ${targets} に書きます（この画面はファイルを書きません）。</p>
${data.questions.filter((q) => q.open).map((q) => card(q)).join('\n')}
${open < data.questions.length ? `<details class="answered"${open ? '' : ' open'}><summary>答えたもの（${data.questions.length - open} 件）</summary>${data.questions.filter((q) => !q.open).map((q) => card(q)).join('\n')}</details>` : ''}
${open ? `<div class="bar"><button id="send" data-label="答えをチャットに送る（{n} 件。うち推奨どおり {r} 件）" data-none="送る答えがありません" disabled>答えをチャットに送る</button><span id="msg" role="status"></span></div>` : ''}`;
}

function progressHtml(data) {
  const step = (k) => { const s = data.steps[k]; return `<tr><th>${STEP_JA[k]}</th><td>${!s?.approved ? '<span class="warn">未承認</span>' : s.changed ? '<span class="warn">承認の後に変わった</span>' : '<span class="ok">承認済み</span>'}</td></tr>`; };
  const rows = data.rows.map((r) => `<tr><td>${esc(r.order ?? '')}</td><td><code>${esc(r.id)}</code></td><td>${esc(r.name)}</td><td>${r.written ? esc(r.old) : '-'}</td><td>${r.written ? esc(r.answered) : '-'}</td><td>${r.agreed === 'yes' ? '<span class="ok">済み</span>' : r.agreed === 'seal broken' ? '<span class="warn">封印不一致</span>' : r.agreed === 'changed since' ? '<span class="warn">合意保留</span>' : '-'}</td><td>${esc(r.new === 'stale' ? '要再実行' : r.new)}</td><td>${esc(rowNext(r))}</td></tr>`).join('');
  return `<table><tbody><tr><th>元のシステム</th><td>${esc(OLD_JA[data.oldSystem] ?? data.oldSystem)}</td></tr>${step('survey')}${step('design')}<tr><th>受入</th><td>${esc(data.acceptance?.label ?? '-')}</td></tr><tr><th>次にすること</th><td>${esc(nextJa(data.next, data.rows, data.nextReason, data.acceptance))}</td></tr></tbody></table>
<h2>機能</h2>${data.rows.length ? `<table><thead><tr><th>順番</th><th>ID</th><th>機能</th><th>元で通った</th><th>回答</th><th>合意</th><th>新で通った</th><th>状態・次</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="lead">migration/plan.md にまだ機能がありません。</p>'}
${data.problems.length ? `<h2>問題</h2><ul>${data.problems.map((p) => `<li>${inline(p)}</li>`).join('')}</ul>` : ''}`;
}

// The whole page for a view.
export function pageHtml(root, view, { token = 'token', nonce = 'nonce' } = {}) {
  const data = state(root, { fresh: true });
  const v = VIEWS.includes(view) ? view : 'questions';
  const open = data.questions.filter((q) => q.open).length;
  const body = !data.hasKit ? '<p class="lead">このフォルダーには migration/kit.json がありません。spec-relay を導入したリポジトリでチャットを開いてください。</p>' : v === 'questions' ? questionsHtml(data) : progressHtml(data);
  return `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>spec-relay</title><style nonce="${nonce}">${CSS}</style></head>
<body data-token="${esc(token)}" data-version="${data.version}" data-view="${v}">
<div class="gone" role="alert">チャットのセッションとつながらないため、この画面は更新されていません（つながり直すと消えます）。</div>
<header><h1>spec-relay</h1><nav><a href="/${esc(token)}/questions"${v === 'questions' ? ' aria-current="page"' : ''}>質問${open ? `（未回答 ${open}）` : ''}</a><a href="/${esc(token)}/progress"${v === 'progress' ? ' aria-current="page"' : ''}>進み具合</a></nav></header>
<main>${body}</main><script nonce="${nonce}">${SCRIPT}</script></body></html>`;
}

// Starts the server: { url(view), go(view), close() }. `ask({ prompt, displayPrompt })` passes answers to the chat.
export function startServer({ root, ask, port = 0 }) {
  const token = crypto.randomBytes(18).toString('base64url');
  let wanted = null;
  let address = null;
  const server = http.createServer((req, res) => {
    // Nothing a request does may stop the process the canvas runs in.
    res.on('error', () => {});
    handle(req, res).catch(() => {
      try { if (res.headersSent || res.writableEnded) res.destroy(); else { res.writeHead(500, { 'content-type': 'text/plain' }); res.end('error'); } } catch { /* gone */ }
    });
  });
  const handle = async (req, res) => {
    const send = (code, type, body, extra = {}) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...extra }); res.end(body); };
    const json = (code, obj) => send(code, 'application/json; charset=utf-8', JSON.stringify(obj));
    // Only this server's own host name: no DNS rebinding.
    if (req.headers.host !== `127.0.0.1:${address.port}`) return send(421, 'text/plain', 'wrong host');
    // The path and query by hand: new URL() throws on some request targets.
    const [pathname, search = ''] = String(req.url ?? '').split('?');
    const [first, name = ''] = pathname.split('/').filter(Boolean);
    const query = new URLSearchParams(search);
    if (first !== token) return send(404, 'text/plain', 'not found');
    const own = req.headers['x-spec-relay'] === '1' && (!req.headers.origin || req.headers.origin === `http://${req.headers.host}`);
    if (req.method === 'GET' && (name === '' || VIEWS.includes(name))) {
      const nonce = crypto.randomBytes(16).toString('base64');
      return send(200, 'text/html; charset=utf-8', pageHtml(root, name || 'questions', { token, nonce }), { 'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors *` });
    }
    if (req.method === 'GET' && name === 'state') {
      if (!own) return json(403, { ok: false, problem: 'not from the page' });
      const go = wanted && wanted !== query.get('view') ? wanted : null;
      if (wanted && !go) wanted = null;
      return json(200, { version: state(root).version, go });
    }
    if (req.method === 'POST' && name === 'answers') {
      if (!own || !/^application\/json\b/.test(req.headers['content-type'] ?? '')) return json(403, { ok: false, problem: 'not from the page' });
      let size = 0;
      const chunks = [];
      for await (const c of req) { size += c.length; if (size > MAX_BODY) return json(413, { ok: false, problem: 'too long' }); chunks.push(c); }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(400, { ok: false, problem: 'not JSON' }); }
      const sent = sentOf(root);
      const result = answersPrompt(root, body?.answers, sent);
      if (!result.ok) return json(409, result);
      // Marked before the chat has it: another panel sending at the same moment is answering again.
      const before = result.accepted.map(({ key }) => [key, sent.get(key)]);
      for (const { key, shown } of result.accepted) sent.set(key, shown);
      try { await ask({ prompt: result.prompt, displayPrompt: result.displayPrompt }); } catch (error) {
        for (const [key, was] of before) if (was === undefined) sent.delete(key); else sent.set(key, was);
        return json(502, { ok: false, problem: String(error?.message ?? error) });
      }
      state(root, { fresh: true });
      return json(200, { ok: true, count: result.count, accepted: result.accepted.map((x) => x.key) });
    }
    return send(404, 'text/plain', 'not found');
  };
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      address = server.address();
      resolve({
        root,
        url: (view = 'questions') => `http://127.0.0.1:${address.port}/${token}/${VIEWS.includes(view) ? view : 'questions'}`,
        go: (view) => { wanted = VIEWS.includes(view) ? view : null; },
        close: () => new Promise((done) => { server.closeAllConnections?.(); server.close(() => done()); }),
      });
    });
  });
}

if (invokedDirectly(import.meta.url)) {
  const i = process.argv.indexOf('--root');
  const root = path.resolve(i > 0 ? process.argv[i + 1] : process.cwd());
  if (!readConfig(root)) console.error(`note: ${root} has no migration/kit.json`);
  const s = await startServer({ root, ask: async ({ prompt }) => { console.log(`\n${prompt}\n`); } });
  console.log(`Open ${s.url('questions')} (Ctrl+C to stop)`);
}
