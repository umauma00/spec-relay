// The review page of one feature: a single HTML file, with nothing loaded from
// elsewhere, that the business side opens in a browser. It shows each
// scenario as 前提・操作・結果 with what the old system actually showed when
// the scenario ran (screenshots, rows, mails), and asks one question per
// scenario: may the new system behave the same? The answers stay in the
// browser while the reviewer works and leave it as a file (or a block of text
// for a mail) that bdd.mjs import takes in.
//
// The page is made from files only, the same way every time, so it looks the
// same whichever model or person runs the kit. Its look follows the kit's
// earlier review page: ink for what the kit wrote, vermilion for what a person
// decided.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHOICES, RUNS_DIR, TAG, answerState, excludedOn, executionProblem, gherkinLib, pageLockFile, readAnswers, createProjectContext, readRun, recordState, reviewDir, runImages, safeName, sealRecord, sha, testsLock,
} from './bdd-model.mjs';
import { featureFlow, flowSvg, resolveExample, scenarioFlows } from './bdd-trail.mjs';
import { OLD_SYSTEM, readConfig } from './config.mjs';
import { esc } from './util.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// The page loads nothing from elsewhere. Because script-src allows
// 'unsafe-inline' for the bundled script, this policy does not block inline
// scripts; it blocks external resource loads, fetch/XHR (connect-src), form
// submissions (form-action), and <base> rewrites (base-uri).
const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">`;
const MANY_SCENARIOS = 40;
const BIG_BYTES = 15 * 1024 * 1024;
const KIND = { Context: ['前提', 'はじめの状態'], Action: ['操作', '利用者がすること'], Outcome: ['結果', 'こうなる'] };

// A step's words, with 「quoted」 values and <slots> marked (including escaped apostrophes).
const words = (text) => esc(text).replace(/「([^」]+)」/g, '「<q>$1</q>」').replace(/&lt;((?:[^&]|&#39;)+?)&gt;/g, '<span class="slot">$1</span>');
const stamp = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

// What the page says about where a scenario stands on the old system.
function standing(s, run) {
  const tag = excludedOn(s, 'old');
  if (tag === TAG.change) return ['st-change', '新しいシステムで変える動き', 'いまのシステムでは動かしていません。新しいシステムでこう変えてよいかをご確認ください。'];
  if (tag === TAG.unverified) return ['st-open', 'いまのシステムでは未確認', null];
  if (tag === TAG.manual) return ['st-manual', '人が確かめる動き', '自動では確かめられないため、移行のあとで担当者が確かめます。'];
  const r = run?.scenarios?.[s.id];
  if (!r || r.hash !== s.hash) return ['st-open', '未実行（下書き）', 'この内容では、まだいまのシステムで動かしていません。'];
  if (r.status !== 'passed') return ['st-fail', 'いまのシステムで失敗', 'いまのシステムで、この通りになりませんでした（下書き）。'];
  return ['st-ok', 'いまのシステムで確認', null];
}

function stepsBlock(s) {
  const groups = { Context: [], Action: [], Outcome: [] };
  for (const st of s.background) groups.Context.push({ ...st, shared: true });
  for (const st of s.steps) groups[st.kind].push(st);
  const item = (st) => {
    const table = st.table ? `<table class="mini">${st.table.map((r, i) => `<tr>${r.map((c) => (i ? `<td>${esc(c)}</td>` : `<th>${esc(c)}</th>`)).join('')}</tr>`).join('')}</table>` : '';
    const doc = st.docString !== null ? `<pre class="doc">${esc(st.docString)}</pre>` : '';
    return `<li${st.shared ? ' class="shared"' : ''}>${words(st.text)}${st.shared ? '<small>（共通の前提）</small>' : ''}${table}${doc}</li>`;
  };
  const col = (k) => `<div class="gwt-col ${k.toLowerCase()}"><div class="gwt-h"><span>${KIND[k][0]}</span><small>${KIND[k][1]}</small></div>${groups[k].length ? `<ol>${groups[k].map(item).join('')}</ol>` : '<p class="none">なし</p>'}</div>`;
  return `<div class="gwt">${col('Context')}<div class="gwt-arrow" aria-hidden="true"></div>${col('Action')}<div class="gwt-arrow" aria-hidden="true"></div>${col('Outcome')}</div>`;
}

function evidenceItem(e, shots, label) {
  const head = `<div class="ev-step">${label ?? words(e.stepText.replace(/^(前提|もし|ならば|かつ|しかし|但し|ただし|然し|且つ|\*)\s*/, ''))}</div>`;
  if (e.kind === 'shot') {
    const key = shots.add(e.file);
    if (!key) return '';
    return `<figure class="ev-item">${head}<button type="button" class="shot" aria-label="画面写真を拡大：${esc(e.caption)}"><img data-shot="${key}" alt="${esc(e.caption)}"></button><figcaption>${esc(e.caption)}</figcaption></figure>`;
  }
  if (e.kind === 'table') return `<div class="ev-item">${head}<div class="ev-kind">記録されたデータ：${esc(e.title)}</div><div class="scroll"><table class="mini"><tr>${e.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>${e.rows.length ? e.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${e.columns.length}">（0 件）</td></tr>`}</table></div></div>`;
  if (e.kind === 'mail') return `<div class="ev-item">${head}<div class="ev-kind">送られたメール（テスト用の受け口で受信）</div><div class="mail"><div><span>宛先</span>${esc(e.to)}</div>${e.cc ? `<div><span>CC</span>${esc(e.cc)}</div>` : ''}${e.bcc ? `<div><span>BCC</span>${esc(e.bcc)}</div>` : ''}<div><span>件名</span>${esc(e.subject)}</div><pre>${esc(e.body)}</pre></div></div>`;
  if (e.kind === 'text') return `<div class="ev-item">${head}<div class="ev-kind">${esc(e.title)}</div><pre class="doc">${esc(e.text)}</pre></div>`;
  return '';
}

function evidenceBlock(s, run, shots) {
  const r = run?.scenarios?.[s.id];
  if (!r || r.hash !== s.hash || r.status === 'excluded') return '';
  const when = `<small>${esc(stamp(run.at))} に実行</small>`;
  if (s.outline) {
    const items = r.pickles.flatMap((p) => p.evidence.map((e) => evidenceItem(e, shots, `${Object.entries(p.values ?? {}).map(([k, v]) => `${esc(k)} ${esc(v)}`).join('・')}：${words(e.stepText.replace(/^(前提|もし|ならば|かつ|しかし|ただし|\*)\s*/, ''))}`)));
    return items.some(Boolean) ? `<div class="ev"><div class="ev-h">いまのシステムで実際に動かした結果 ${when}</div><div class="ev-list">${items.join('')}</div></div>` : '';
  }
  const items = (r.pickles[0]?.evidence ?? []).map((e) => evidenceItem(e, shots));
  return items.some(Boolean) ? `<div class="ev"><div class="ev-h">いまのシステムで実際に動かした結果 ${when}</div><div class="ev-list">${items.join('')}</div></div>` : '';
}

// The screens the scenario went through on the old system, as chips.
function flowBlock(s, run) {
  const r = run?.scenarios?.[s.id];
  if (!r || r.hash !== s.hash || r.status === 'excluded') return '';
  const flows = scenarioFlows(r);
  if (!flows.length) return '';
  const chips = (flow) => flow.map((f, i) => `${i ? '<span class="fl-to" aria-hidden="true">→</span>' : ''}<span class="fl-sc${i ? '' : ' first'}" title="${esc(f.path)}">${esc(f.title || f.path)}</span>`).join('');
  const label = (values) => (s.outline && flows.length > 1 ? `<span class="fl-when">${values.map((v) => Object.entries(v ?? {}).map(([k, x]) => `${esc(k)} ${esc(x)}`).join('・')).join('／')}</span>` : '');
  return `<div class="fl"><div class="fl-h">画面の流れ</div>${flows.map((f) => `<div class="fl-row">${label(f.values)}${chips(f.flow)}</div>`).join('')}</div>`;
}

// The examples of an outline as a table of conditions and results, each row
// with what happened on the old system.
function examplesBlock(s, run) {
  const r = run?.scenarios?.[s.id];
  const examples = new Map(s.pickles.map((sp) => [sp.exampleKey, resolveExample(s, sp, r).pickle]));
  return s.examples.map((ex) => {
    const outcome = (h) => s.steps.some((st) => st.kind === 'Outcome' && st.text.includes(`<${h}>`)) && !s.steps.some((st) => st.kind !== 'Outcome' && st.text.includes(`<${h}>`));
    const ins = ex.header.filter((h) => !outcome(h));
    const outs = ex.header.filter(outcome);
    const cell = (row, h) => esc(row.values[ex.header.indexOf(h)]);
    const result = (row) => { const p = examples.get(row.exampleKey); return p?.status === 'passed' ? '<span class="ok">確認</span>' : p ? '<span class="ng">失敗</span>' : '<span class="na">未実行</span>'; };
    return `<div class="dt"><div class="dt-h">${esc(ex.name || '条件と結果の表')} <small>${ex.rows.length} 通り</small></div><div class="scroll"><table class="decide"><thead><tr>${ins.map((h) => `<th class="in">${esc(h)}<small>条件</small></th>`).join('')}${outs.length ? '<th class="to" aria-hidden="true"></th>' : ''}${outs.map((h) => `<th class="out">${esc(h)}<small>結果</small></th>`).join('')}<th>いまのシステム</th></tr></thead><tbody>${ex.rows.map((row) => `<tr>${ins.map((h) => `<td class="in">${cell(row, h)}</td>`).join('')}${outs.length ? '<td class="to" aria-hidden="true">→</td>' : ''}${outs.map((h) => `<td class="out">${cell(row, h)}</td>`).join('')}<td>${result(row)}</td></tr>`).join('')}</tbody></table></div></div>`;
  }).join('');
}

// What changed since a reviewer last answered this scenario: the lines that
// went and the lines that came.
function changedBlock(s, earlier) {
  if (!earlier) return '';
  const before = new Set(earlier.text);
  const after = new Set(s.text);
  const gone = earlier.text.filter((l) => !after.has(l));
  const came = s.text.filter((l) => !before.has(l));
  if (!gone.length && !came.length) return '';
  return `<div class="changed"><div class="changed-h">前回のご回答（${esc(stamp(earlier.at))}）から変わりました</div>${gone.map((l) => `<div class="was"><span>前</span>${esc(l)}</div>`).join('')}${came.map((l) => `<div class="now"><span>今</span>${esc(l)}</div>`).join('')}</div>`;
}

const ANSWER_CHOICES = [
  ['keep', CHOICES.keep, '新しいシステムでも同じ動きにします'],
  ['change', CHOICES.change, '新しいシステムでは変えます（どう変えるかを書いてください）'],
  ['unused', CHOICES.unused, '新しいシステムには作りません'],
  ['unsure', CHOICES.unsure, '担当者に確認します（何が分からないかを書いてください）'],
];
function answerBlock(s) {
  // A scenario the new system changes on purpose asks about the new behaviour.
  const changes = s.tags.includes(TAG.change);
  const question = changes ? `「${esc(s.name)}」は、新しいシステムではこの動きでよいですか` : `「${esc(s.name)}」は、新しいシステムでも同じでよいですか`;
  const choices = changes ? ANSWER_CHOICES.map(([v, t, sub]) => [v, t, v === 'keep' ? '新しいシステムはこの動きにします' : v === 'change' ? 'この変え方ではなく、別の動きにします（どうするかを書いてください）' : sub]) : ANSWER_CHOICES;
  return `<fieldset class="ans" data-id="${esc(s.id)}"><legend>${question}</legend><div class="choices">${choices.map(([v, t, sub]) => `<label class="choice"><input type="radio" name="a-${esc(s.id)}" value="${v}"><span class="ct">${t}</span><span class="cs">${sub}</span></label>`).join('')}</div><label class="cm"><span>コメント（「変えたい」「分からない」のときはお書きください）</span><textarea rows="2" data-comment="${esc(s.id)}"></textarea></label></fieldset>`;
}

// Answered 「このままでよい」 by everyone who answered this text, on a page made
// with the tests as they are now: not asked again.
const settledOn = (current, lock) => current.length > 0 && current.every((a) => !a.conflict && a.choice === 'keep' && a.lock === lock);

// What the scenario sent to other systems on the old system, in a line the
// business reads (mails show in full with the evidence).
function outsideBlock(s, run) {
  const r = run?.scenarios?.[s.id];
  if (!r || r.hash !== s.hash) return '';
  const seen = new Set();
  for (const p of r.pickles ?? []) {
    for (const [name, calls] of Object.entries(p.outside?.calls ?? {})) for (const c of calls) seen.add(`${name}：${c.method} ${c.path}`);
    for (const [name, mails] of Object.entries(p.outside?.mails ?? {})) for (const m of mails) seen.add(`${name}：メール「${m.subject}」（${[...(m.to ?? []), ...(m.cc ?? []), ...(m.bcc ?? [])].join('、')}）`);
  }
  if (!seen.size) return '';
  return `<div class="sc-note">ほかのシステムへの連絡（テスト用の受け口で受けたもの）：${[...seen].map((k) => `<code>${esc(k)}</code>`).join('、')}</div>`;
}

function scenarioCard(s, run, state, shots, dev, lock) {
  const [cls, label, note] = standing(s, run);
  const { current, earlier } = state[s.id];
  const keptBy = current.filter((a) => a.choice === 'keep').map((a) => a.reviewer);
  const settled = settledOn(current, lock);
  const retest = !settled && current.length > 0 && current.every((a) => !a.conflict && a.choice === 'keep');
  const prior = current.length ? `<div class="prior">ご回答済み：${current.map((a) => `${esc(a.reviewer)}「${a.conflict ? '回答が競合しています' : esc(CHOICES[a.choice])}」${a.comment ? `（${esc(a.comment)}）` : ''}`).join('、')}</div>` : '';
  const unverified = s.tags.includes(TAG.unverified) ? '<div class="ev-none"><b>△ いまのシステムで動かしていません。</b>元のプログラムを読んで書いたシナリオです。業務でご存じの動きと合っているか、特にご確認ください。</div>' : '';
  const estimated = s.tags.includes(TAG.estimated) ? '<div class="ev-none"><b>△ 外部のシステムの応答は、本物ではなく仕様書から作ったものです。</b>相手のシステムが実際にこう答えるかは確かめていません。</div>' : '';
  const body = `${s.description ? `<p class="sc-desc">${esc(s.description)}</p>` : ''}${changedBlock(s, earlier)}${note ? `<p class="sc-note">${esc(note)}</p>` : ''}${stepsBlock(s)}${s.outline ? examplesBlock(s, run) : ''}${flowBlock(s, run)}${unverified}${estimated}${outsideBlock(s, run)}${evidenceBlock(s, run, shots)}${dev && s.notes.length ? `<div class="dev-ref">${s.notes.map(esc).join('<br>')}</div>` : ''}`;
  const head = `<header class="sc-h"><span class="sc-id">${esc(s.id)}</span><h3>${esc(s.name)}</h3><span class="badge ${cls}">${esc(label)}</span>${earlier && !current.length ? '<span class="badge st-new">変更あり</span>' : ''}<span class="mark" aria-live="polite"></span></header>`;
  if (settled) {
    // Already answered 「このままでよい」 for this text: folded, and not asked again.
    return `<article class="sc is-settled" id="sc-${esc(s.id)}" data-settled="1"><details><summary>${head}<span class="settled">ご回答済み（${keptBy.map(esc).join('、')}「このままでよい」）・開いて見る</span></summary>${body}${answerBlock(s)}</details></article>`;
  }
  const again = retest ? '<p class="sc-note">前回のご回答の後で、このシナリオを確かめるテストが変わり、いまのシステムでもう一度動かしました。お手数ですが、もう一度お答えください。</p>' : '';
  return `<article class="sc" id="sc-${esc(s.id)}">${head}${prior}${again}${body}${answerBlock(s)}</article>`;
}

function glossary(root) {
  // The survey's glossary (migration/survey/glossary.md), or one beside the features.
  let text = '';
  for (const rel of ['migration/survey/glossary.md', 'migration/glossary.md']) {
    try { text = fs.readFileSync(path.join(root, rel), 'utf8'); break; } catch { /* the next one */ }
  }
  if (!text) return [];
  return text.split('\n').filter((l) => /^\s*\|/.test(l) && !/^\s*\|\s*-/.test(l)).map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())).slice(1).filter((r) => r.length >= 2 && r[0]);
}

function howTo() {
  const box = (x, n, t, s) => `<g><rect x="${x}" y="8" width="208" height="64" class="d-box"/><text x="${x + 16}" y="34" class="d-num">${n}</text><text x="${x + 44}" y="34" class="d-name">${t}</text><text x="${x + 44}" y="56" class="d-sub">${s}</text></g>`;
  const arrow = (x) => `<path d="M${x} 40h24" class="d-line" marker-end="url(#ah)"/>`;
  return `<svg viewBox="0 0 712 80" class="dia" role="img" aria-label="確認の仕方：読む、選ぶ、送る"><defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="d-head"/></marker></defs>${box(8, '1', '読む', 'シナリオと画面写真')}${arrow(220)}${box(252, '2', '選ぶ', 'シナリオごとに4つから1つ')}${arrow(464)}${box(496, '3', '送る', '回答を書き出して返送')}</svg>`;
}

// Writes the review page: { code, file, bytes, warnings, problems }.
export function renderReview(root, id, { out, dev = false, draft = false } = {}) {
  const lib = gherkinLib(root);
  if (lib.problem) return { code: 2, problems: [lib.problem] };
  const context = createProjectContext(root, { lib, featureId: id, keepImages: true });
  const { features, problems } = context.parsed;
  if (problems.length) return { code: 2, problems };
  const feature = features.find((f) => f.id === id);
  if (!feature) return { code: 2, problems: [`no feature has the id ${id}`] };
  // Evidence from a record changed after the kit wrote it (its seal, or a
  // screenshot's hash, no longer matches) is not shown to the reviewers.
  const recordProblems = recordState(root, id, true, context).problems.filter((p) => p.startsWith(`${RUNS_DIR}/old/`) || p.includes('/answers/'));
  if (recordProblems.length) return { code: 1, problems: recordProblems };
  // A run from before the person said the old system cannot run is not evidence.
  let run = feature.scenarios.some((s) => !excludedOn(s, 'old')) ? readRun(root, 'old', id, context) : null;
  const lock = testsLock(root, feature, context);
  if (lock.problems.length) return { code: 2, problems: lock.problems };
  const issue = executionProblem(run);
  if (issue && !draft) return { code: 1, problems: [issue] };
  if (issue) run = null;
  if (run && run.lock !== lock.hash && !draft) {
    return { code: 1, problems: [`${id}: tests/bdd/ changed after the last run on the old system, so the page would show what other tests saw. Run \`bdd.mjs run old\` again (or write a draft page with --draft).`] };
  }
  if (run && run.lock !== lock.hash) run = null;
  // Hide ambiguous evidence in drafts as well as blocking a final review.
  if (run) {
    const scenarios = { ...run.scenarios };
    for (const s of feature.scenarios) {
      if (s.pickles.some((sp) => !resolveExample(s, sp, scenarios[s.id]).pickle)) delete scenarios[s.id];
    }
    run = { ...run, scenarios };
  }
  const notReady = feature.scenarios.filter((s) => {
    const r = run?.scenarios?.[s.id];
    return !excludedOn(s, 'old') && (r?.status !== 'passed' || s.pickles.some((sp) => resolveExample(s, sp, r).code));
  });
  if (notReady.length && !draft) {
    return { code: 1, problems: [`${id}: these scenarios have not passed on the old system as they are now, so the page would show behaviour nobody has seen the old system do:`, ...notReady.map((s) => `  ${s.id} ${s.name}`), 'Run `bdd.mjs run old` until they pass (or write a draft page with --draft).'] };
  }
  const state = answerState(feature, readAnswers(root, id, context));
  const images = runImages(root, 'old', id);
  const shotMap = new Map();
  const shots = {
    add(file) {
      if (!file) return null;
      if (!shotMap.has(file)) {
        let bytes;
        const image = path.join(images, path.basename(file));
        try { bytes = context.images.get(image) ?? fs.readFileSync(image); } catch { return null; }
        shotMap.set(file, { key: `s${shotMap.size + 1}`, uri: `data:image/jpeg;base64,${bytes.toString('base64')}` });
      }
      return shotMap.get(file).key;
    },
  };
  const toAsk = feature.scenarios.filter((s) => !settledOn(state[s.id].current, lock.hash));
  const counts = {
    all: feature.scenarios.length,
    seen: feature.scenarios.filter((s) => standing(s, run)[0] === 'st-ok').length,
    open: feature.scenarios.filter((s) => s.tags.includes(TAG.unverified)).length,
    changed: feature.scenarios.filter((s) => state[s.id].earlier && !state[s.id].current.length).length,
  };
  // The person said at setup that the old system cannot run: the whole page is read from the code.
  const said = String(readConfig(root)?.oldSystem ?? '').trim().toLowerCase();
  const readOnly = OLD_SYSTEM.includes(said) && said === 'none';
  const screens = flowSvg(featureFlow(feature, run), { label: `「${feature.name}」の画面の流れ` });
  const groups = feature.rules.map((r, i) => `<section class="rule">${r.name ? `<h2><span class="rule-n">決まり ${i + 1 - (feature.rules[0].name === null ? 1 : 0)}</span>${esc(r.name)}</h2>` : '<h2><span class="rule-n">シナリオ</span></h2>'}${r.description ? `<p class="rule-desc">${esc(r.description)}</p>` : ''}${r.scenarios.map((s) => scenarioCard(s, run, state, shots, dev, lock.hash)).join('')}</section>`).join('');
  const toc = feature.rules.map((r) => `<li>${r.name ? `<span class="toc-rule">${esc(r.name)}</span>` : ''}<ol>${r.scenarios.map((s) => `<li><a href="#sc-${esc(s.id)}" data-toc="${esc(s.id)}"><span class="cell"></span><span class="t">${esc(s.name)}</span></a></li>`).join('')}</ol></li>`).join('');
  const terms = glossary(root);
  const css = fs.readFileSync(path.join(HERE, 'bdd-review', 'review.css'), 'utf8');
  const js = fs.readFileSync(path.join(HERE, 'bdd-review', 'review.js'), 'utf8');
  const meta = {
    kind: 'spec-relay-review', version: 1, feature: feature.id, name: feature.name, draft: Boolean(issue) || notReady.length > 0 || Boolean(run && run.lock !== lock.hash),
    // The tests the evidence on this page came from: the answers carry it back.
    // Without an old run it is the tests as they are now, but only when nothing
    // of the feature runs there: a draft before the old run carries no lock,
    // so its answers cannot agree.
    lock: run?.lock ?? (feature.scenarios.some((s) => !excludedOn(s, 'old')) ? null : lock.hash),
    // Pages opened from files share one browser storage: keep this project's answers apart.
    store: `${feature.id}:${sha(path.resolve(root), 8)}`,
    scenarios: feature.scenarios.map((s) => ({ id: s.id, name: s.name, hash: s.hash, text: s.text, ask: toAsk.includes(s) })),
  };
  const shotData = Object.fromEntries([...shotMap.values()].map((v) => [v.key, v.uri]));
  const json = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
  const generated = new Date().toISOString();
  const html = `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${CSP}
<title>業務レビュー：${esc(feature.name)}</title>
<style>${css}</style></head>
<body>
<a class="skip" href="#scenarios">シナリオへ移動</a>
<header class="cover">
  ${meta.draft ? '<p class="draft">下書きです。まだいまのシステムで確かめていないシナリオがあります。</p>' : ''}
  <div class="kicker">業務レビュー${feature.context ? `｜${esc(feature.context)}` : ''}</div>
  <h1>「${esc(feature.name)}」の動き</h1>
  ${readOnly ? '<p class="draft">いまのシステムを動かせないため、このページのシナリオはすべて、いまのプログラムを読んで書いたものです。実際の動きと違うことがあります。普段の業務で見ている動きと違う所がないか、特に注意してお読みください。</p>' : ''}
  <p class="lead">いまのシステムの動きを、新しいシステムに移します。「いまのシステムで確認」の印があるシナリオは、<b>いまのシステムを実際に動かして確かめた動き</b>です。新しいシステムでもその動きでよいかを、シナリオごとにお答えください。</p>
  ${feature.description ? `<p class="desc">${esc(feature.description).replace(/\n/g, '<br>')}</p>` : ''}
  <dl class="facts"><div><dt>シナリオ</dt><dd>${counts.all} 件（展開例 ${feature.scenarios.reduce((n, s) => n + s.pickles.length, 0)}件）</dd></div><div><dt>いまのシステムで確認</dt><dd>${counts.seen} 件</dd></div><div><dt>今回お答えいただく</dt><dd>${toAsk.length} 件${counts.changed ? `<small>前回から変わったもの ${counts.changed}</small>` : ''}</dd></div>${counts.open ? `<div><dt>いまのシステムでは未確認</dt><dd class="warn">${counts.open} 件</dd></div>` : ''}</dl>
  <section class="howto" aria-labelledby="howto-h"><h2 id="howto-h">確認の仕方</h2>${howTo()}
    <ul class="howto-notes"><li>このファイルは、パソコンに保存してからブラウザー（Edge・Chrome）で開いてください。メールのプレビューでは動きません。</li><li>回答はこのブラウザーに自動で保存されます。途中で閉じても、同じパソコンで開けば続きから再開できます。</li><li>最後に下の「回答を書き出す」でファイルを保存し、返送してください。ファイルを送れないときは「回答をコピー」でメール本文に貼り付けてください。</li></ul>
    <label class="who"><span>お名前</span><input id="reviewer" autocomplete="name" placeholder="例：営業部 佐藤"></label>
  </section>
</header>
<details class="toc-m"><summary>シナリオの一覧（${counts.all} 件）</summary><ol>${toc}</ol></details>
<nav class="toc" aria-label="シナリオの一覧"><div class="toc-h">シナリオ <span id="left"></span></div><ol>${toc}</ol></nav>
<main>
<div class="filter"><label><input type="checkbox" id="only-open"> まだ答えていないシナリオだけ表示</label></div>
${screens ? `<section class="block" aria-labelledby="flow-h"><h2 id="flow-h">画面の流れ</h2><p class="note">いまのシステムでシナリオを動かしたときに通った画面です。色の付いた枠は、シナリオが始まる画面です。点線は前の画面に戻る動きです。画面が多いときは横にずらして見られます。</p><div class="scroll">${screens}</div></section>` : ''}
<section id="scenarios" aria-label="決まりとシナリオ">${groups}</section>
<section class="block" aria-labelledby="miss-h"><h2 id="miss-h">書かれていない動きはありますか</h2><p class="note">例外的な使い方、月末や年度末だけの動き、ほかの部署の使い方など、上にない動きをご存じでしたらお書きください。</p><textarea id="missing" rows="4" aria-labelledby="miss-h"></textarea></section>
${terms.length ? `<section class="block" aria-labelledby="gl-h"><h2 id="gl-h">用語</h2><dl class="glossary">${terms.map(([t, d]) => `<div><dt>${esc(t)}</dt><dd>${esc(d)}</dd></div>`).join('')}</dl></section>` : ''}
${dev ? `<details class="block dev"><summary>開発者向けの情報</summary><p>${esc(feature.file)} ／ いまのシステム ${esc(run?.base ?? '')}（${esc(stamp(run?.at))}）／ 作成 ${esc(stamp(generated))}</p><pre class="src">${esc(fs.readFileSync(path.join(root, feature.file), 'utf8'))}</pre></details>` : ''}
</main>
<footer class="bar"><div class="prog"><span id="done-n">0</span> / <span id="ask-n">${toAsk.length}</span> 回答済み<span class="cells" id="cells">${feature.scenarios.map((s) => `<a href="#sc-${esc(s.id)}" data-cell="${esc(s.id)}" title="${esc(s.name)}"></a>`).join('')}</span></div><div class="acts"><button id="next" type="button">次の未回答へ</button><button id="copy" type="button">回答をコピー</button><button id="export" type="button" class="primary">回答を書き出す</button></div></footer>
<dialog id="zoom" aria-label="画面写真"><form method="dialog"><button>閉じる ×</button></form><img alt=""></dialog>
<div id="toast" role="status" aria-live="polite"></div>
<script type="application/json" id="meta">${json(meta)}</script>
<script type="application/json" id="shots">${json(shotData)}</script>
<script>${js}</script>
</body></html>
`;
  const file = out ? path.resolve(root, out) : path.join(reviewDir(root, id), `review-${safeName(id)}-${generated.replace(/[^0-9]/g, '').slice(0, 12)}.html`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
  // Which tests/bdd/ files the page's evidence came from, for bdd.mjs agree to
  // name what changed after the review.
  if (meta.lock) {
    const record = pageLockFile(root, id, meta.lock);
    fs.mkdirSync(path.dirname(record), { recursive: true });
    fs.writeFileSync(record, `${JSON.stringify(sealRecord({ lock: meta.lock, lockFiles: run?.lock ? run.lockFiles ?? {} : lock.files }), null, 2)}\n`);
  }
  const bytes = Buffer.byteLength(html);
  const warnings = [];
  if (counts.all > MANY_SCENARIOS) warnings.push(`${counts.all} scenarios in one page; above ${MANY_SCENARIOS} a reviewer rarely reads to the end. Split the feature into smaller ones.`);
  if (bytes > BIG_BYTES) warnings.push(`the page is ${Math.round(bytes / 1024 / 1024)} MB; mail usually refuses files this big. Use a shared folder, or split the feature.`);
  if (meta.draft) warnings.push('this is a draft: some scenarios have not passed on the old system');
  return { code: 0, file, bytes, warnings, hash: sha(html, 8) };
}
