// What the scenarios went through, as support.mjs records it on every run
// without any step asking: the screens (address and title), the requests the
// browser sent to the system, the checks each step made, and what changed in
// the data when the adapters have snapshot(). From that:
//
//   - the screen flow of a scenario and of a whole feature, drawn for the
//     review page (the same picture every time: no layout engine, no model);
//   - the gaps of a feature: entry points of plan.md that no scenario reached
//     on the old system, and 結果 steps that checked nothing (they would pass
//     on any system);
//   - the differences between the old and the new run of the same scenario
//     beyond what the steps check: other screens, other requests, other data,
//     other calls and mails to the outside systems.
import { isDeepStrictEqual } from 'node:util';
import { changedNewFiles } from './bdd-state.mjs';
import { TAG, excludedOn, sha } from './bdd-model.mjs';
import { outsideKey, summarizeKeys } from './outside.mjs';
import { esc } from './util.mjs';


// --- one scenario ---------------------------------------------------------------------

// The screens of one run of a scenario, in order, a reload of the same screen once.
export function screenFlow(pickle) {
  const flow = [];
  for (const v of pickle?.visits ?? []) {
    if (flow.length && flow[flow.length - 1].path === v.path) { if (!flow[flow.length - 1].title && v.title) flow[flow.length - 1].title = v.title; continue; }
    flow.push({ path: v.path, title: v.title ?? '', ...(v.actual ? { actual: v.actual } : {}) });
  }
  return flow;
}

// The scenarios of a run that are as they are now and ran there: [{ s, r }].
function current(feature, run) {
  return feature.scenarios.map((s) => ({ s, r: run?.scenarios?.[s.id] })).filter(({ s, r }) => r && r.hash === s.hash && r.status !== 'excluded');
}

// The kinds of a scenario's steps in the order Gherkin runs them (background first).
export const stepKinds = (s) => [...s.background, ...s.steps].map((st) => ({ kind: st.kind, text: st.text }));

// --- the feature's screen flow --------------------------------------------------------

// Every screen and every move between two screens the scenarios of a run made:
// { nodes: [{ path, title, starts, scenarios }], edges: [{ from, to, scenarios }] }.
export function featureFlow(feature, run) {
  const nodes = new Map();
  const edges = new Map();
  for (const { s, r } of current(feature, run)) {
    for (const p of r.pickles ?? []) {
      const flow = screenFlow(p);
      flow.forEach((screen, i) => {
        const n = nodes.get(screen.path) ?? { path: screen.path, title: '', starts: false, scenarios: new Set() };
        if (!n.title && screen.title) n.title = screen.title;
        if (i === 0) n.starts = true;
        n.scenarios.add(s.id);
        nodes.set(screen.path, n);
        if (i > 0) {
          const key = `${flow[i - 1].path}\n${screen.path}`;
          const e = edges.get(key) ?? { from: flow[i - 1].path, to: screen.path, scenarios: new Set() };
          e.scenarios.add(s.id);
          edges.set(key, e);
        }
      });
    }
  }
  const list = (set) => [...set];
  return {
    nodes: [...nodes.values()].map((n) => ({ ...n, scenarios: list(n.scenarios) })),
    edges: [...edges.values()].map((e) => ({ ...e, scenarios: list(e.scenarios) })),
  };
}

const W = 196; const H = 54; const GX = 28; const GY = 46; const PAD = 16; const SIDE = 56;
const cut = (text, n) => { const chars = [...String(text ?? '')]; return chars.length > n ? `${chars.slice(0, n - 1).join('')}…` : chars.join(''); };

// The screen flow as an SVG at its own size (the page scrolls it sideways on a
// phone rather than shrinking the words): each screen in the row after the
// screens that lead to it, in the order the scenarios first reach them. A move
// to the next row goes straight down; one that skips rows goes round the left;
// a move back up or across a row goes round the right, dashed. Returns ''
// when there is no screen.
export function flowSvg(flow, { label = '画面の流れ' } = {}) {
  const { nodes, edges } = flow;
  if (!nodes.length) return '';
  const order = new Map(nodes.map((n, i) => [n.path, i]));
  const row = new Map();
  for (const n of nodes) {
    const before = edges.filter((e) => e.to === n.path && order.get(e.from) < order.get(n.path)).map((e) => row.get(e.from) ?? 0);
    row.set(n.path, before.length ? Math.max(...before) + 1 : 0);
  }
  const rows = [];
  // biome-ignore lint/suspicious/noAssignInExpressions: initializes each row bucket on first push.
  for (const n of nodes) (rows[row.get(n.path)] ??= []).push(n);
  const inner = Math.max(...rows.map((r) => r.length)) * (W + GX) - GX;
  const width = SIDE + inner + SIDE + PAD * 2;
  const at = new Map();
  rows.forEach((r, y) => { r.forEach((n, x) => {
    const left = PAD + SIDE + (inner - (r.length * (W + GX) - GX)) / 2 + x * (W + GX);
    at.set(n.path, { x: left, y: PAD + y * (H + GY) });
  }); });
  const height = PAD * 2 + rows.length * (H + GY) - GY;
  let lefts = 0; let rights = 0;
  const lines = edges.map((e) => {
    const a = at.get(e.from); const b = at.get(e.to);
    const names = `<title>${esc(e.scenarios.join('、'))}</title>`;
    const down = order.get(e.from) < order.get(e.to) && row.get(e.from) < row.get(e.to);
    if (down && row.get(e.to) - row.get(e.from) === 1) {
      const x1 = a.x + W / 2; const y1 = a.y + H; const x2 = b.x + W / 2; const y2 = b.y;
      const my = (y1 + y2) / 2;
      return `<path d="M${x1} ${y1} C${x1} ${my} ${x2} ${my} ${x2} ${y2 - 2}" class="d-line" marker-end="url(#fh)">${names}</path>`;
    }
    if (down) {
      // Past the rows between: round the left, so it is not read as the chain.
      const k = lefts++; const shift = (k % 3 - 1) * 8;
      const x1 = a.x; const y1 = a.y + H / 2 + shift; const x2 = b.x; const y2 = b.y + H / 2 + shift;
      const bend = Math.max(4, PAD + SIDE - 18 - (k % 3) * 12);
      return `<path d="M${x1} ${y1} C${bend} ${y1} ${bend} ${y2} ${x2 - 2} ${y2}" class="d-line" marker-end="url(#fh)">${names}</path>`;
    }
    // Back, or across the same row: round the right, dashed.
    const k = rights++; const shift = (k % 3 - 1) * 8;
    const x1 = a.x + W; const y1 = a.y + H / 2 + shift; const x2 = b.x + W; const y2 = b.y + H / 2 - shift;
    const bend = Math.min(width - 4, Math.max(x1, x2) + 22 + (k % 3) * 12);
    return `<path d="M${x1} ${y1} C${bend} ${y1} ${bend} ${y2} ${x2 + 2} ${y2}" class="d-line dash" marker-end="url(#fh)">${names}</path>`;
  }).join('');
  const boxes = nodes.map((n) => {
    const { x, y } = at.get(n.path);
    return `<g><title>${esc(`${n.title || n.path}（${n.path}）：${n.scenarios.join('、')}`)}</title><rect x="${x}" y="${y}" width="${W}" height="${H}" rx="3" class="d-box${n.starts ? ' main' : ''}"/><text x="${x + 12}" y="${y + 23}" class="d-name">${esc(cut(n.title || n.path, 12))}</text><text x="${x + 12}" y="${y + 43}" class="d-id">${esc(cut(n.path, 26))}</text></g>`;
  }).join('');
  const w = Math.round(width); const h = Math.round(height);
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" class="dia screens" role="img" aria-label="${esc(label)}：${esc(nodes.map((n) => n.title || n.path).join('、'))}"><defs><marker id="fh" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="d-head"/></marker></defs>${lines}${boxes}</svg>`;
}

// The distinct screen flows of a scenario's runs (an outline's examples may
// take different paths): [{ flow, values: [example values] }].
export function scenarioFlows(r) {
  const out = [];
  for (const p of r?.pickles ?? []) {
    const flow = screenFlow(p);
    if (!flow.length) continue;
    const key = flow.map((f) => f.path).join('\n');
    const same = out.find((o) => o.key === key);
    if (same) same.values.push(p.values); else out.push({ key, flow, values: [p.values] });
  }
  return out;
}

// --- gaps -----------------------------------------------------------------------------

const METHOD = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE|CONNECT)\s+/i;
export const entryKey = entry => entry.trim().replace(METHOD, (_, method) => `${method.toUpperCase()} `);

export function entryAssignments(plan, inventory) {
  const owners = new Map();
  const issues = [];
  const notices = [];
  for (const f of plan) for (const entry of f.entries) {
    const key = entryKey(entry);
    if (!owners.has(key)) owners.set(key, new Set());
    owners.get(key).add(f.id);
  }
  const keys = new Set([...owners.keys(), ...inventory.map(entryKey)]);
  for (const key of keys) {
    const ids = [...(owners.get(key) ?? [])];
    if (!ids.length) issues.push({ code: 'ENTRY_UNASSIGNED', entry: key, reason: `entry points of migration/survey/inventory.md that no feature of migration/plan.md takes (its 入口 column, in backticks): ${key}` });
    if (ids.length > 1) issues.push({ code: 'ENTRY_MULTIPLE_OWNERS', entry: key, reason: `${key} の主担当が重複しています（${ids.join('、')}）。共用する機能は「参照入口」に移してください` });
    const bare = key.replace(METHOD, '');
    if (bare !== key && keys.has(bare)) notices.push({ code: 'ENTRY_METHOD_OVERLAP', entry: key, reason: `要確認：${bare} と ${key} はメソッドの指定が重なります` });
  }
  for (const f of plan) for (const key of f.references ?? []) {
    if (!owners.has(entryKey(key))) issues.push({ code: 'ENTRY_REFERENCE_UNOWNED', feature: f.id, entry: key, reason: `${f.id} の参照入口 ${key} に主担当がいません` });
  }
  return { issues, notices };
}

export const gapText = i => `[${i.code}] ${i.reason}`;

export function outcomeChecks(feature, oldRun, { newRun, phase = 'old' } = {}) {
  const issues = [];
  let total = 0;
  let verified = 0;
  for (const s of feature.scenarios) {
    const kinds = stepKinds(s);
    const base = { feature: feature.id, scenario: s.id };
    const hasOutcome = kinds.some(k => k.kind === 'Outcome');
    if (!hasOutcome) issues.push({ ...base, code: 'NO_OUTCOME', reason: `${s.id} に「ならば」がありません。期待する結果を書いてください`, nextAction: 'add ならば' });
    if (excludedOn(s, 'new')) continue;
    const side = excludedOn(s, 'old') ? 'new' : 'old';
    if (side === 'new' && phase !== 'new') continue;
    total += s.pickles.length;
    if (!hasOutcome) continue;
    const record = (side === 'old' ? oldRun : newRun)?.scenarios?.[s.id];
    // 未実行・版違い・失敗は実行判定で扱う。成功した記録には各例の証拠が必要。
    if (!record || record.hash !== s.hash || record.status === 'excluded') continue;
    for (const sp of s.pickles) {
      const { pickle, code } = resolveExample(s, sp, record);
      if (code && record.status !== 'passed') continue;
      const checks = pickle?.checks;
      const example = { ...base, side, line: sp.line, ...(sp.exampleKey && { exampleKey: sp.exampleKey }), nextAction: `rerun ${side}` };
      const values = Object.entries(sp.values ?? {}).map(([k, v]) => `${k}=${v}`).join('、');
      const label = `${s.id}（${sp.line}行目、${side === 'old' ? '元' : '新'}${values ? `、${values}` : ''}）`;
      if (code || !Array.isArray(checks) || checks.length !== kinds.length || !Array.from(checks).every(n => Number.isSafeInteger(n) && n >= 0)) {
        issues.push({ ...example, code: 'CHECKS_UNKNOWN', reason: `${label} の確認回数が不明です（期待するステップ数 ${kinds.length}、記録 ${Array.isArray(checks) ? checks.length : 'なし'}）。tests/bdd/support.mjs をキットの最新版に更新し、bdd.mjs run ${side} で再実行してください` });
        continue;
      }
      const empty = kinds.filter((k, i) => k.kind === 'Outcome' && checks[i] === 0);
      for (const k of empty) issues.push({ ...example, code: 'NO_ASSERTION', step: k.text, reason: `${label} の「ならば ${k.text}」で expect が0回です。support.mjs の expect で結果を確かめてください` });
      if (!empty.length) verified++;
    }
  }
  return { issues, verified, total };
}

// An entry of plan.md as an address pattern, or null when it is not one (a
// batch, a mail). `*` is one part of a path, `**` any number; {id}, :id and
// <id> are one part too. A query in the entry (?action=confirm) must be in the
// request as written.
export function entryPattern(entry) {
  const text = String(entry ?? '').trim();
  const method = text.match(METHOD)?.[1]?.toUpperCase() ?? null;
  const address = text.replace(METHOD, '').split('#')[0].trim();
  const separator = address.indexOf('?');
  const where = separator < 0 ? address : address.slice(0, separator);
  const query = separator < 0 ? '' : address.slice(separator + 1);
  if (!where.startsWith('/')) return null;
  const glob = where
    .replace(/\{[^/}]+\}|<[^/>]+>|(?<=\/):[^/]+/g, '\u0001')
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: \u0000 and \u0001 are temporary sentinels used while escaping globs.
    .replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*').replace(/\u0001/g, '[^/]+');
  const re = new RegExp(`^${glob}/?$`, 'i');
  const params = [...new URLSearchParams(query)];
  const queryOk = (search) => { const got = new URLSearchParams(search ?? ''); return params.every(([k, v]) => got.getAll(k).includes(v)); };
  return { method, re, test: (x) => re.test(x.path) && queryOk(x.query) && (!method || method === String(x.method ?? '').toUpperCase()) };
}

// What the scenarios of a feature leave out: { entries: [{ entry, reached, manual }], unchecked: [{ id, step }], problems }.
// `entries` are the feature's entry points from plan.md.
// `deps` are the outside systems of tests/bdd/stubs.json: a scenario that got
// answers made from a contract (level 3), or written by hand for a level 1 or 2
// system, says so with @推定.
const GUESSED = new Set(['file', 'step', 'recording of another call']);
export function findGaps(feature, oldRun, entries = [], deps = [], options = {}) {
  // finish は check で判定した同じ例と理由を報告にも使う。
  const outcomes = options.outcomes ?? outcomeChecks(feature, oldRun, options);
  const runs = current(feature, oldRun);
  // The requests the browser sent, with their method; a screen a single-page
  // app shows without a request counts for an entry that names no method.
  const sent = runs.flatMap(({ r }) => (r.pickles ?? []).flatMap((p) => p.requests ?? []));
  const shown = runs.flatMap(({ r }) => (r.pickles ?? []).flatMap((p) => p.visits ?? []));
  const notRun = feature.scenarios.filter((s) => excludedOn(s, 'old'));
  const entryRows = entries.map((entry) => {
    const pattern = entryPattern(entry);
    if (!pattern) return { entry, reached: false, manual: true };
    const reached = sent.some(pattern.test) || (!pattern.method && shown.some((v) => pattern.test({ ...v, method: null })));
    if (reached) return { entry, reached, manual: false };
    // An entry the old system cannot run (IE mode, ActiveX, a printout): the
    // @元で未確認 or @手動 scenarios that cover it name it in their description,
    // and a person checks them instead of a run.
    const named = new RegExp(`(?<![\\w/.%-])${entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w/.-])`);
    const by = entry.trim() === '/' ? [] : notRun.filter((s) => (s.tags.includes(TAG.unverified) || s.tags.includes(TAG.manual)) && named.test(String(s.description ?? ''))).map((s) => s.id);
    return by.length ? { entry, reached: false, manual: true, by } : { entry, reached, manual: false };
  });
  const notes = [];
  const issues = [];
  for (const { s, r } of runs) {
    for (const p of r.pickles ?? []) {
      if (p.trailCut) issues.push({ code: 'trail-cut', feature: feature.id, scenario: s.id, line: p.line, reason: `${s.id}（${p.line}行目）：画面・リクエストの記録上限を超えたため、入口の網羅を確認できません` });
      if (p.last && !(p.visits ?? []).length) notes.push(`${s.id}: used a browser but recorded no screen of the system (did it go to another address than --base?)`);
    }
  }
  if (!issues.length) for (const e of entryRows) {
    if (!e.manual && !e.reached) issues.push({ code: 'ENTRY_UNREACHED', feature: feature.id, entry: e.entry, reason: `entry ${e.entry}: no scenario reached it on the old system${notRun.length ? ` (${notRun.map((s) => s.id).join(', ')} do not run there)` : ''}; write a scenario that goes there, or, when the old system cannot run it, name it in the description of the @元で未確認 or @手動 scenario that covers it, or move the entry to the feature that does` });
  }
  issues.push(...outcomes.issues);
  const unchecked = outcomes.issues.filter(i => i.code === 'NO_ASSERTION').map(i => ({ id: i.scenario, step: i.step }));
  const problems = issues.map(gapText);
  const level = new Map(deps.map((d) => [d.name, d.level]));
  for (const { s, r } of runs) {
    const calls = (r.pickles ?? []).flatMap((p) => Object.entries(p.outside?.calls ?? {}).flatMap(([name, list]) => list.map((c) => ({ name, ...c }))));
    // An answer written by hand (a reply file or a step), or a recording of
    // another call, is not what the real system said: the review must say so.
    // Level 4 calls are never sent anywhere, and their answers are written by
    // hand by design.
    const guessed = [...new Set(calls.filter((c) => [1, 2, 3].includes(level.get(c.name)) && GUESSED.has(c.answeredBy)).map((c) => `${c.name} (level ${level.get(c.name)}${c.answeredBy === 'recording of another call' ? ', a recording of another call' : ''})`))];
    if (guessed.length && !s.tags.includes(TAG.estimated)) problems.push(`${s.id}: got answers that are not the real system's from ${guessed.join(', ')} but has no ${TAG.estimated}; tag it, so the review shows them as guessed, or let the real or recorded system answer`);
    for (const c of calls.filter((x) => x.answeredBy === 'none')) problems.push(`${s.id}: ${c.name} had no reply for ${c.method} ${c.path}${c.query ?? ''} (it got 501); add one in tests/bdd/stubs/${c.name}/`);
    const unread = (r.pickles ?? []).find((p) => p.data?.error)?.data.error;
    if (unread) problems.push(`${s.id}: the data was not read (${unread}); fix snapshot() of the old adapter before the review, since a change after it sends the features back`);
    for (const p of r.pickles ?? []) if (p.outside?.error) notes.push(`${s.id}: the outside systems were not read (${p.outside.error})`);
  }
  // A guess or a scenario read from the code only says why, for the reviewers.
  for (const s of feature.scenarios) {
    const why = [TAG.estimated, TAG.unverified].filter((t) => s.tags.includes(t));
    if (why.length && !String(s.description ?? '').trim()) problems.push(`${s.id}: ${why.join(' and ')} without a description; say under the scenario's name what could not be run or read (the old system cannot reach it, an outside API's answer from its contract, a library without source) so the reviewers know what is a guess`);
  }
  if (!options.oldUnavailable && !runs.length && notRun.length < feature.scenarios.length) problems.push(`${feature.id}: no run on the old system for the scenarios as they are now`);
  return { entries: entryRows, outcomes, unchecked, problems, issues, notes: [...new Set(notes)] };
}

// --- the old and the new run ------------------------------------------------------------

// Keep in sync with templates/bdd/support.mjs. Only column names fold case.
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
export const summarizeRows = rows => summarizeKeys(rows.map(rowKey));
const validTotal = (total, shown) => Number.isSafeInteger(total?.count) && total.count >= shown && /^[a-f0-9]{64}$/.test(total.digest);
const sameTotal = (a, b) => a.count === b.count && a.digest === b.digest;
const byName = obj => new Map(Object.entries(obj ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
const namesOf = (a, b) => [...new Set([...a.keys(), ...b.keys()])].sort();

function completeData(data) {
  return data?.changes && Object.values(data.changes).every(c => {
    if (!c?.cut) return Boolean(c);
    const kinds = ['added', 'removed'];
    return kinds.every(k => validTotal(c.totals?.[k], c[k]?.length ?? 0))
      && kinds.some(k => c.totals[k].count > (c[k]?.length ?? 0));
  });
}

function completeOutside(outside) {
  if (!outside?.cut) return true;
  let exceeded = false;
  for (const kind of ['calls', 'mails']) {
    for (const [name, items] of Object.entries(outside[kind] ?? {})) {
      const total = outside.totals?.[kind]?.[name];
      if (!validTotal(total, items.length)) return false;
      if (total.count > items.length) exceeded = true;
    }
  }
  return exceeded;
}

export function dataDifferences(oldData, newData) {
  if (!oldData && !newData) return [];
  if (oldData?.error || newData?.error || !completeData(oldData) || !completeData(newData)) {
    return [{ table: '', what: 'snapshot', old: oldData?.error, new: newData?.error }];
  }
  const o = byName(oldData.changes); const n = byName(newData.changes);
  const out = [];
  for (const table of namesOf(o, n)) {
    const a = o.get(table); const b = n.get(table);
    for (const what of ['added', 'removed']) {
      const left = a?.[what] ?? []; const right = b?.[what] ?? [];
      const x = a?.totals?.[what] ?? summarizeRows(left);
      const y = b?.totals?.[what] ?? summarizeRows(right);
      if (!sameTotal(x, y)) out.push({
        table, what, old: left, new: right,
        ...(a?.cut || b?.cut ? { totals: [x, y], oldCount: x.count, newCount: y.count } : {}),
      });
    }
  }
  return out;
}

function stateDifferences(a, b) {
  if (!a?.tables || !b?.tables || a.error || b.error) return [];
  const o = byName(a.tables); const n = byName(b.tables);
  return namesOf(o, n).filter(t => o.has(t) && n.has(t) && o.get(t) !== n.get(t))
    .map(table => ({ table, old: o.get(table), new: n.get(table) }));
}

// What the systems sent to the outside systems (calls and mails) and the other
// did not: [{ name, kind, onlyOld: [label], onlyNew: [label] }].
const outsideLabel = (item) => ('subject' in item ? `mail 「${item.subject}」 to ${(item.to ?? []).join(', ')}${item.cc?.length ? ` cc ${item.cc.join(', ')}` : ''}${item.bcc?.length ? ` bcc ${item.bcc.join(', ')}` : ''}` : `${item.method} ${item.path}${item.query ?? ''}`);
export function outsideDifferences(po, pn) {
  const a = po?.outside; const b = pn?.outside;
  if (!a && !b) return [];
  if (a?.error || b?.error || !a || !b || !completeOutside(a) || !completeOutside(b)) return [{ name: '', kind: 'error', onlyOld: [a?.error ?? (a ? 'recorded' : 'not recorded')], onlyNew: [b?.error ?? (b ? 'recorded' : 'not recorded')] }];
  const out = [];
  for (const kind of ['calls', 'mails']) {
    const names = [...new Set([...Object.keys(a[kind] ?? {}), ...Object.keys(b[kind] ?? {})])].sort();
    for (const name of names) {
      const left = [...(a[kind]?.[name] ?? [])]; const right = [...(b[kind]?.[name] ?? [])];
      const x = a.totals?.[kind]?.[name] ?? summarizeKeys(left.map(outsideKey));
      const y = b.totals?.[kind]?.[name] ?? summarizeKeys(right.map(outsideKey));
      if (sameTotal(x, y)) continue;
      if (x.count > left.length || y.count > right.length) {
        // Samples may be in different orders. Only the full totals establish a difference.
        out.push({ name, kind, totals: [x, y], oldCount: x.count, newCount: y.count, onlyOld: [], onlyNew: [] });
        continue;
      }
      const onlyNew = [];
      for (const item of right) {
        const i = left.findIndex((x) => outsideKey(x) === outsideKey(item));
        if (i >= 0) left.splice(i, 1); else onlyNew.push(item);
      }
      if (left.length || onlyNew.length) {
        // The same call or mail with other content reads better as one line.
        const same = left.map(outsideLabel).filter((l) => onlyNew.map(outsideLabel).includes(l));
        out.push({ name, kind, totals: [x, y], onlyOld: left.map((x) => `${outsideLabel(x)}${same.includes(outsideLabel(x)) ? ' (other content)' : ''}`), onlyNew: onlyNew.map((x) => `${outsideLabel(x)}${same.includes(outsideLabel(x)) ? ' (other content)' : ''}`), old: left, new: onlyNew });
      }
    }
  }
  return out;
}

// What the browser asked the system to change: reads (GET) differ whenever a
// page becomes a single-page app with an API, so only the writes compare.
function writeDifferences(a, b) {
  const result = { changes: [], counts: [], onlyOld: [], onlyNew: [] };
  if (!a || !b || a.writeCounts === null || b.writeCounts === null) return result;
  const known = Array.isArray(a.writeCounts) && Array.isArray(b.writeCounts);
  if (!known && (a.trailCut || b.trailCut)) return result;
  const counts = p => {
    const map = new Map();
    const items = Array.isArray(p.writeCounts) ? p.writeCounts : p.requests ?? [];
    for (const item of items) {
      const method = String(item.method).toUpperCase();
      if (['GET', 'HEAD', 'OPTIONS'].includes(method)) continue;
      // Legacy requests have the query in a separate field, without an allowlist.
      const path = known ? item.path : String(item.path).split('?')[0];
      map.set(`${method} ${path}`, item.count);
    }
    return map;
  };
  const left = counts(a); const right = counts(b);
  for (const key of namesOf(left, right)) {
    if (!known) {
      if (!left.has(key)) result.onlyNew.push(key);
      if (!right.has(key)) result.onlyOld.push(key);
      continue;
    }
    const old = left.get(key) ?? 0; const next = right.get(key) ?? 0;
    if (old === next) continue;
    result.changes.push({ key, old, next });
    result.counts.push(`${key}　旧${old}回・新${next}回`);
  }
  return result;
}

function observations(po, pn, required, issue, notice) {
  for (const [field, label] of [['data', 'データの変化'], ['outside', '外部への送信'], ['stateAfter', '実行後の件数'], ['writeCounts', '書き込み回数']]) {
    const needed = required.includes(field);
    if (po[field] == null && pn[field] == null && needed) {
      if (field === 'writeCounts') {
        const api = po[field] === null && pn[field] === null;
        issue('both', api ? 'counts-na' : 'counts-unknown', `${label}は双方とも未取得（${api ? 'page 未使用のため対象外' : 'counts-unknown'}）`);
      } else issue('both', field, `${label}は双方とも未取得`);
      continue;
    }
    for (const [side, p] of [['old', po], ['new', pn]]) {
      const value = p[field];
      if (field === 'writeCounts' && !Array.isArray(value)) {
        const api = value === null;
        (needed ? issue : notice)(side, api ? 'counts-na' : 'counts-unknown', api
          ? 'page 未使用のため書き込み回数は対象外です'
          : '書き込み回数は不明です（counts-unknown）。回数の確認には最新の support.mjs で再実行してください');
      } else if (!value) {
        if (needed || (field !== 'stateAfter' && (po[field] || pn[field]))) issue(side, field, `${label}の記録がありません`);
        else if (field === 'stateAfter' && (po[field] || pn[field])) notice(side, field, '実行後の件数は未取得です');
      } else if (value.error) {
        issue(side, field, `${label}を確認できません（${value.error}）`);
      } else if (field === 'data' && !completeData(value)) {
        issue(side, 'data-incomplete', 'データの変化の全件集計がありません');
      } else if (field === 'outside' && !completeOutside(value)) {
        issue(side, 'outside-incomplete', '外部送信の記録上限を超え、全件集計がありません');
      } else if (field === 'stateAfter' && (!value.tables || !Object.values(value.tables).every(n => Number.isSafeInteger(n) && n >= 0))) {
        issue(side, field, '実行後のテーブル件数を確認できません');
      }
    }
  }
  if (po.stateAfter?.tables && pn.stateAfter?.tables) {
    const a = byName(po.stateAfter.tables); const b = byName(pn.stateAfter.tables);
    for (const table of namesOf(a, b)) {
      if (!a.has(table) || !b.has(table)) issue(a.has(table) ? 'new' : 'old', 'stateAfter', `${table} の実行後の件数は未取得です`);
    }
  }
  for (const [side, p] of [['old', po], ['new', pn]]) {
    if (p.trailCut) issue(side, 'trail-cut', '画面・リクエストの記録上限を超えました');
    for (const kind of ['calls', 'mails']) {
      for (const [name, total] of Object.entries(p.outside?.totals?.[kind] ?? {})) {
        if (total?.count > 200) notice(side, 'outside-cut', `${name} の外部送信は全${total.count}件です（明細は先頭200件）`);
      }
    }
  }
}

// Legacy records can only be trusted at the original line, with the same values.
export function resolveExample(s, sp, record) {
  if (!record) return { code: 'missing', reason: '実行記録がありません' };
  if (record.hash !== s.hash) return { code: 'scenario-version', reason: 'シナリオの版が違います' };
  const matches = (Array.isArray(record.pickles) ? record.pickles : []).filter((p) => p && (p.exampleKey !== undefined
    ? p.exampleKey === sp.exampleKey
    : p.line === sp.line && (sp.values === null || isDeepStrictEqual(p.values, sp.values))));
  if (!matches.length) return { code: 'missing', reason: '対応する例の記録がありません' };
  if (matches.length > 1) return { code: 'duplicate', reason: '対応する例の記録が重複しています' };
  const pickle = matches[0];
  // A shifted identical row can land on another table's former line.
  if (pickle.exampleKey === undefined && sp.values !== null) {
    const sameRows = (rows) => rows.filter((p) => p && isDeepStrictEqual(p.values, sp.values)).map((p) => p.line).sort((a, b) => a - b);
    if (!isDeepStrictEqual(sameRows(s.pickles), sameRows(record.pickles))) {
      return { code: 'ambiguous', reason: '同じ値の行の対応が分かりません' };
    }
  }
  if (pickle.status !== 'passed') return { pickle, code: 'failed', reason: '例が通過していません' };
  return { pickle };
}

export function compareRuns(feature, oldRun, newRun, lock = oldRun?.lock ?? newRun?.lock, open = newRun?.open, { required = [] } = {}) {
  const staleNew = changedNewFiles(newRun, open).length > 0;
  const out = [];
  for (const s of feature.scenarios) {
    const excluded = excludedOn(s, 'old') || excludedOn(s, 'new');
    const current = (run) => run?.lock === lock && run?.scenarios?.[s.id]?.hash === s.hash ? run.scenarios[s.id] : null;
    const o = current(oldRun); const n = staleNew ? null : current(newRun);
    const pickles = s.pickles.map((sp) => {
      const notices = [];
      const notice = (side, code, reason) => notices.push({ code, side, scenario: s.id, line: sp.line, reason });
      const issues = [];
      const issue = (side, code, reason) => issues.push({
        code, feature: feature.id, scenario: s.id, exampleKey: sp.exampleKey, line: sp.line, side, reason,
        nextAction: side === 'both' ? '新旧両方で記録を取得してください' : side === 'old' ? `bdd.mjs run old --feature ${feature.id} --base <URL>` : 'bdd.mjs run new --base <URL>',
      });
      const lookup = (run, side) => {
        if (side === 'new' && staleNew) {
          if (!excluded) issue(side, 'new-files-changed', '新側専用ファイルが変更されました');
          return null;
        }
        if (run && run.lock !== lock) {
          if (!excluded) issue(side, 'test-version', 'テストの版が違います');
          return null;
        }
        const result = resolveExample(s, sp, run?.scenarios?.[s.id]);
        if (!excluded && result.code) issue(side, result.code, result.reason);
        return result.pickle ?? null;
      };
      const po = lookup(oldRun, 'old'); const pn = lookup(newRun, 'new');
      const fo = screenFlow(po); const fn = screenFlow(pn);
      const both = !excluded && !issues.length;
      if (both) observations(po, pn, required, issue, notice);
      const flow = both && !po.trailCut && !pn.trailCut ? {
        paths: fo.map((f) => f.path).join(' → ') !== fn.map((f) => f.path).join(' → '),
        titles: fo.length === fn.length && fo.some((f, i) => f.title && fn[i].title && f.title !== fn[i].title),
      } : { paths: false, titles: false };
      const requests = writeDifferences(both ? po : null, pn);
      const stateAfter = both ? stateDifferences(po.stateAfter, pn.stateAfter) : [];
      const data = both ? dataDifferences(po.data, pn.data).filter((d) => d.what !== 'snapshot') : [];
      const outside = both ? outsideDifferences(po, pn).filter((d) => d.kind !== 'error') : [];
      const differs = flow.paths || flow.titles || stateAfter.length > 0 || requests.counts.length > 0 || requests.onlyOld.length > 0 || requests.onlyNew.length > 0 || data.length > 0 || outside.length > 0;
      const state = excluded ? 'excluded' : issues.length ? 'incomplete' : differs ? 'different' : 'equal';
      return { state, excluded, issues, notices, stateAfter, exampleKey: sp.exampleKey, values: sp.values, line: sp.line, old: po, new: pn, oldFlow: fo, newFlow: fn, compared: both && !issues.length, flow, requests, data, outside, differs };
    });
    out.push({ s, old: o, new: n, pickles });
  }
  return out;
}

export function summarizeComparison(feature, oldRun, newRun, lock, open, options = {}) {
  const scenarios = compareRuns(feature, oldRun, newRun, lock, open, options);
  const counts = { required: 0, compared: 0, equal: 0, different: 0, incomplete: 0, excluded: 0 };
  const issues = [];
  const exclusions = [];
  const notices = [];
  for (const { s, pickles } of scenarios) {
    for (const p of pickles) {
      counts[p.state]++;
      issues.push(...p.issues);
      notices.push(...p.notices);
      if (p.excluded) exclusions.push({ scenario: s.id, exampleKey: p.exampleKey, reason: p.excluded });
    }
  }
  counts.compared = counts.equal + counts.different;
  counts.required = counts.compared + counts.incomplete;
  return { ...counts, issues, notices, exclusions, scenarios };
}

export function comparisonText(c) {
  const tags = [...new Set(c.exclusions.map((e) => e.reason))];
  return `比較対象${c.required ? ` ${c.required}例` : 'なし'}・比較済み ${c.compared}例・未比較 ${c.incomplete}例・差あり ${c.different}例・対象外 ${c.excluded}例${tags.length ? `（${tags.join('、')}）` : ''}`;
}

export function noticeText(i) {
  return `${i.scenario}（${i.line}行目）${i.side === 'old' ? '旧' : '新'}：${i.reason}`;
}

export function issueText(i) {
  if (i.side === 'both') return `${i.scenario}（${i.line}行目）未比較：${i.reason}。${i.nextAction}`;
  return `${i.scenario}（${i.line}行目）未比較：${i.side === 'old' ? '元' : '新'}のシステムで${i.reason}。再実行：${i.nextAction}`;
}

// One line per example that differs, for check and the command line.
export function differenceLines(compared) {
  const lines = [];
  for (const c of compared) {
    for (const p of c.pickles) {
      if (!p.differs) continue;
      const where = p.values ? ` [${Object.entries(p.values).map(([k, v]) => `${k} ${v}`).join(', ')}]` : '';
      const what = [
        p.flow.paths && `screens ${p.oldFlow.map((f) => f.path).join('→') || '(none)'} / new ${p.newFlow.map((f) => f.path).join('→') || '(none)'}`,
        p.flow.titles && 'screen titles',
        ...p.requests.counts,
        ...p.stateAfter.map(d => `${d.table} 実行後　旧${d.old}件・新${d.new}件`),
        p.requests.onlyOld.length && `writes only on old: ${p.requests.onlyOld.join(', ')}`,
        p.requests.onlyNew.length && `writes only on new: ${p.requests.onlyNew.join(', ')}`,
        p.data.length && `data: ${p.data.map(d => `${d.table} ${d.what} ${d.oldCount ?? d.old.length}/${d.newCount ?? d.new.length}`).join(', ')}`,
        ...(p.outside ?? []).map((d) => (d.oldCount !== undefined ? `${d.name} 外部送信に差あり　旧${d.oldCount}件・新${d.newCount}件` : `${d.name}: ${[d.onlyOld.length && `only on old ${d.onlyOld.join(', ')}`, d.onlyNew.length && `only on new ${d.onlyNew.join(', ')}`].filter(Boolean).join('; ')}`)),
      ].filter(Boolean);
      lines.push(`${c.s.id}${where}: ${what.join('; ')}`);
    }
  }
  return lines;
}

// Use the same normalized, full multiset totals as the comparison, even when
// the run kept only samples. Display labels are never part of the identity.
export function structuredDifferences(feature, compared) {
  const differences = [];
  const digest = value => sha(JSON.stringify(value), 64);
  for (const { s, pickles } of compared) {
    for (const p of pickles) {
      if (p.state !== 'different') continue;
      const add = (kind, target, old, next, detail) => {
        const tuple = { feature, scenario: s.id, exampleKey: p.exampleKey, kind, target, oldValueDigest: digest(old), newValueDigest: digest(next) };
        differences.push({ ...tuple, differenceId: digest(tuple), line: `${s.id}（${p.line}行目） ${kind} ${target} ${detail}` });
      };
      for (const [flag, key, kind] of [['paths', 'path', 'screen-flow'], ['titles', 'title', 'screen-title']]) {
        if (!p.flow[flag]) continue;
        const values = [p.oldFlow, p.newFlow].map(flow => flow.map(v => v[key]));
        add(kind, '画面', ...values, values.map(v => v.join('→')).join(' / '));
      }
      for (const { key, old, next } of p.requests.changes) add('write-count', key, old, next, `旧${old}回・新${next}回`);
      for (const key of p.requests.onlyOld) add('write-only-old', key, true, false, '旧のみ');
      for (const key of p.requests.onlyNew) add('write-only-new', key, false, true, '新のみ');
      for (const d of p.stateAfter) add('state-after', d.table, d.old, d.new, `旧${d.old}件・新${d.new}件`);
      for (const d of [...p.data, ...p.outside]) {
        const [a, b] = d.totals ?? [summarizeRows(d.old), summarizeRows(d.new)];
        add(d.what ? `data-${d.what}` : `outside-${d.kind}`, d.table ?? d.name, [a.count, a.digest], [b.count, b.digest], `旧${a.count}件・新${b.count}件`);
      }
    }
  }
  return differences;
}
