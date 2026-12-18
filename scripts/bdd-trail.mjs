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
import { TAG, excludedOn } from './bdd-model.mjs';
import { outsideKey } from './outside.mjs';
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

const METHOD = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/i;
// An entry of plan.md as an address pattern, or null when it is not one (a
// batch, a mail). `*` is one part of a path, `**` any number; {id}, :id and
// <id> are one part too. A query in the entry (?action=confirm) must be in the
// request as written.
export function entryPattern(entry) {
  const text = String(entry ?? '').trim();
  const method = text.match(METHOD)?.[1]?.toUpperCase() ?? null;
  const [where, query = ''] = text.replace(METHOD, '').split('#')[0].trim().split('?');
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
export function findGaps(feature, oldRun, entries = [], deps = []) {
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
  // A 結果 step that made no check passes on any system.
  const unchecked = [];
  const notes = [];
  for (const { s, r } of runs) {
    const kinds = stepKinds(s);
    const empty = new Set();
    for (const p of r.pickles ?? []) {
      if (p.last && !(p.visits ?? []).length) notes.push(`${s.id}: used a browser but recorded no screen of the system (did it go to another address than --base?)`);
      if (p.status !== 'passed' || !Array.isArray(p.checks)) continue;
      if (p.checks.length !== kinds.length) { notes.push(`${s.id}: ${p.checks.length} step(s) counted, ${kinds.length} in the scenario; its checks were not compared (run it again with this kit's support.mjs)`); continue; }
      kinds.forEach((k, i) => { if (k.kind === 'Outcome' && !p.checks[i]) empty.add(k.text); });
    }
    for (const step of empty) unchecked.push({ id: s.id, step });
  }
  const problems = [];
  for (const e of entryRows) {
    if (e.manual) continue;
    if (!e.reached) problems.push(`entry ${e.entry}: no scenario reached it on the old system${notRun.length ? ` (${notRun.map((s) => s.id).join(', ')} do not run there)` : ''}; write a scenario that goes there, or, when the old system cannot run it, name it in the description of the @元で未確認 or @手動 scenario that covers it, or move the entry to the feature that does`);
  }
  for (const u of unchecked) problems.push(`${u.id}: the 結果 step 「${u.step}」 checked nothing (no expect), so it passes on any system; make its step definition check what it says`);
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
    for (const p of r.pickles ?? []) if (p.outside?.error) notes.push(`${s.id}: the outside systems were not read (${p.outside.error})`);
  }
  // A guess or a scenario read from the code only says why, for the reviewers.
  for (const s of feature.scenarios) {
    const why = [TAG.estimated, TAG.unverified].filter((t) => s.tags.includes(t));
    if (why.length && !String(s.description ?? '').trim()) problems.push(`${s.id}: ${why.join(' and ')} without a description; say under the scenario's name what could not be run or read (the old system cannot reach it, an outside API's answer from its contract, a library without source) so the reviewers know what is a guess`);
  }
  if (!runs.length) problems.push(`${feature.id}: no run on the old system for the scenarios as they are now`);
  return { entries: entryRows, unchecked, problems, notes: [...new Set(notes)] };
}

// --- the old and the new run ------------------------------------------------------------

const lowerKeys = (row) => (row && typeof row === 'object' && !Array.isArray(row) ? Object.fromEntries(Object.entries(row).map(([k, v]) => [k.toLowerCase(), v])) : row);
// A number the database driver gives as text ("10") is the same value as 10.
const plain = (v) => (v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));
const rowKey = (row) => { const r = lowerKeys(row); return JSON.stringify(r && typeof r === 'object' ? Object.keys(r).sort().map((k) => [k, plain(r[k])]) : plain(r)); };
const tally = (rows) => { const m = new Map(); for (const row of rows ?? []) { const k = rowKey(row); m.set(k, (m.get(k) ?? 0) + 1); } return m; };
const sameTally = (a, b) => a.size === b.size && [...a].every(([k, n]) => b.get(k) === n);

// Where the data changes of two runs differ: [{ table, what, old, new }].
export function dataDifferences(oldData, newData) {
  if (!oldData && !newData) return [];
  if (oldData?.error || newData?.error) return [{ table: '', what: 'snapshot', old: oldData?.error ?? '', new: newData?.error ?? '' }];
  if (!oldData || !newData) return [{ table: '', what: 'snapshot', old: oldData ? 'recorded' : 'no snapshot()', new: newData ? 'recorded' : 'no snapshot()' }];
  const byName = (changes) => new Map(Object.entries(changes ?? {}).map(([t, c]) => [t.toLowerCase(), { name: t, ...c }]));
  const o = byName(oldData.changes); const n = byName(newData.changes);
  const out = [];
  for (const t of [...new Set([...o.keys(), ...n.keys()])].sort()) {
    const a = o.get(t) ?? { name: t, added: [], removed: [] };
    const b = n.get(t) ?? { name: t, added: [], removed: [] };
    for (const what of ['added', 'removed']) {
      if (!sameTally(tally(a[what]), tally(b[what]))) out.push({ table: a.name ?? b.name, what, old: a[what] ?? [], new: b[what] ?? [] });
    }
  }
  return out;
}

// What the systems sent to the outside systems (calls and mails) and the other
// did not: [{ name, kind, onlyOld: [label], onlyNew: [label] }].
const outsideLabel = (item) => ('subject' in item ? `mail 「${item.subject}」 to ${(item.to ?? []).join(', ')}` : `${item.method} ${item.path}${item.query ?? ''}`);
export function outsideDifferences(po, pn) {
  const a = po?.outside; const b = pn?.outside;
  if (!a && !b) return [];
  if (a?.error || b?.error || !a || !b) return [{ name: '', kind: 'error', onlyOld: [a?.error ?? (a ? 'recorded' : 'not recorded')], onlyNew: [b?.error ?? (b ? 'recorded' : 'not recorded')] }];
  const out = [];
  for (const kind of ['calls', 'mails']) {
    const names = [...new Set([...Object.keys(a[kind] ?? {}), ...Object.keys(b[kind] ?? {})])].sort();
    for (const name of names) {
      const left = [...(a[kind]?.[name] ?? [])]; const right = [...(b[kind]?.[name] ?? [])];
      const onlyNew = [];
      for (const item of right) {
        const i = left.findIndex((x) => outsideKey(x) === outsideKey(item));
        if (i >= 0) left.splice(i, 1); else onlyNew.push(item);
      }
      if (left.length || onlyNew.length) {
        // The same call or mail with other content reads better as one line.
        const same = left.map(outsideLabel).filter((l) => onlyNew.map(outsideLabel).includes(l));
        out.push({ name, kind, onlyOld: left.map((x) => `${outsideLabel(x)}${same.includes(outsideLabel(x)) ? ' (other content)' : ''}`), onlyNew: onlyNew.map((x) => `${outsideLabel(x)}${same.includes(outsideLabel(x)) ? ' (other content)' : ''}`), old: left, new: onlyNew });
      }
    }
  }
  return out;
}

// What the browser asked the system to change: reads (GET) differ whenever a
// page becomes a single-page app with an API, so only the writes compare.
const requestSet = (p) => [...new Set((p?.requests ?? []).filter((q) => !['GET', 'HEAD', 'OPTIONS'].includes(String(q.method).toUpperCase())).map((q) => `${q.method} ${q.path}`))];

// Each scenario's runs on both systems side by side, with what differs beyond
// the steps' own checks: [{ s, pickles: [{ values, old, new, flow, requests, data, differs }] }].
export function compareRuns(feature, oldRun, newRun) {
  const out = [];
  for (const s of feature.scenarios) {
    if (excludedOn(s, 'new')) continue;
    const ro = oldRun?.scenarios?.[s.id]; const rn = newRun?.scenarios?.[s.id];
    const o = ro?.hash === s.hash ? ro : null; const n = rn?.hash === s.hash ? rn : null;
    const pickles = s.pickles.map((sp) => {
      const po = o?.pickles?.find((p) => p.line === sp.line) ?? null;
      const pn = n?.pickles?.find((p) => p.line === sp.line) ?? null;
      const fo = screenFlow(po); const fn = screenFlow(pn);
      // Only two runs that both passed: a failure stops the run early, and the run says why.
      const both = Boolean(po && pn && po.status === 'passed' && pn.status === 'passed' && !excludedOn(s, 'old'));
      const flow = both ? {
        paths: fo.map((f) => f.path).join(' → ') !== fn.map((f) => f.path).join(' → '),
        titles: fo.length === fn.length && fo.some((f, i) => f.title && fn[i].title && f.title !== fn[i].title),
      } : { paths: false, titles: false };
      const ro2 = requestSet(po); const rn2 = requestSet(pn);
      const requests = both ? { onlyOld: ro2.filter((x) => !rn2.includes(x)), onlyNew: rn2.filter((x) => !ro2.includes(x)) } : { onlyOld: [], onlyNew: [] };
      const data = both ? dataDifferences(po.data, pn.data) : [];
      const outside = both ? outsideDifferences(po, pn) : [];
      const differs = flow.paths || flow.titles || requests.onlyOld.length > 0 || requests.onlyNew.length > 0 || data.length > 0 || outside.length > 0;
      return { values: sp.values, line: sp.line, old: po, new: pn, oldFlow: fo, newFlow: fn, compared: both, flow, requests, data, outside, differs };
    });
    out.push({ s, old: o, new: n, pickles });
  }
  return out;
}

// One line per scenario that differs, for check and the command line.
export function differenceLines(compared) {
  const lines = [];
  for (const c of compared) {
    for (const p of c.pickles) {
      if (!p.differs) continue;
      const where = p.values ? ` [${Object.entries(p.values).map(([k, v]) => `${k} ${v}`).join(', ')}]` : '';
      const what = [
        p.flow.paths && `screens ${p.oldFlow.map((f) => f.path).join('→') || '(none)'} / new ${p.newFlow.map((f) => f.path).join('→') || '(none)'}`,
        p.flow.titles && 'screen titles',
        p.requests.onlyOld.length && `writes only on old: ${p.requests.onlyOld.join(', ')}`,
        p.requests.onlyNew.length && `writes only on new: ${p.requests.onlyNew.join(', ')}`,
        p.data.length && `data: ${p.data.map((d) => (d.what === 'snapshot' ? `snapshot (old: ${d.old}; new: ${d.new})` : `${d.table} ${d.what} ${d.old.length}/${d.new.length}`)).join(', ')}`,
        ...(p.outside ?? []).map((d) => (d.kind === 'error' ? `outside systems (old: ${d.onlyOld[0]}; new: ${d.onlyNew[0]})` : `${d.name}: ${[d.onlyOld.length && `only on old ${d.onlyOld.join(', ')}`, d.onlyNew.length && `only on new ${d.onlyNew.join(', ')}`].filter(Boolean).join('; ')}`)),
      ].filter(Boolean);
      lines.push(`${c.s.id}${where}: ${what.join('; ')}`);
    }
  }
  return lines;
}

