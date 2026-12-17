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
//     beyond what the steps check: other screens, other requests, other data.
import { excludedOn } from './bdd-model.mjs';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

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

const W = 196; const H = 54; const GX = 28; const GY = 46; const PAD = 16;
const cut = (text, n) => { const chars = [...String(text ?? '')]; return chars.length > n ? `${chars.slice(0, n - 1).join('')}…` : chars.join(''); };

// The screen flow as an SVG, top to bottom: each screen in the row after the
// screens that lead to it (in the order the scenarios first reach them), a
// move back up drawn dashed on the right. Returns '' when there is no screen.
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
  for (const n of nodes) (rows[row.get(n.path)] ??= []).push(n);
  const width = Math.max(...rows.map((r) => r.length)) * (W + GX) - GX + PAD * 2 + 40;
  const at = new Map();
  rows.forEach((r, y) => r.forEach((n, x) => {
    const left = PAD + (width - PAD * 2 - 40 - (r.length * (W + GX) - GX)) / 2 + x * (W + GX);
    at.set(n.path, { x: left, y: PAD + y * (H + GY) });
  }));
  const height = PAD * 2 + rows.length * (H + GY) - GY;
  const lines = edges.map((e) => {
    const a = at.get(e.from); const b = at.get(e.to);
    const names = `<title>${esc(e.scenarios.join('、'))}</title>`;
    if (order.get(e.from) < order.get(e.to) && row.get(e.from) < row.get(e.to)) {
      const x1 = a.x + W / 2; const y1 = a.y + H; const x2 = b.x + W / 2; const y2 = b.y;
      const my = (y1 + y2) / 2;
      return `<path d="M${x1} ${y1} C${x1} ${my} ${x2} ${my} ${x2} ${y2 - 2}" class="d-line" marker-end="url(#fh)">${names}</path>`;
    }
    // Back, or across the same row: around the right side.
    const x1 = a.x + W; const y1 = a.y + H / 2; const x2 = b.x + W; const y2 = b.y + H / 2;
    const bend = Math.max(x1, x2) + 30;
    return `<path d="M${x1} ${y1} C${bend} ${y1} ${bend} ${y2} ${x2 + 2} ${y2}" class="d-line dash" marker-end="url(#fh)">${names}</path>`;
  }).join('');
  const boxes = nodes.map((n) => {
    const { x, y } = at.get(n.path);
    return `<g><title>${esc(`${n.title || n.path}（${n.path}）：${n.scenarios.join('、')}`)}</title><rect x="${x}" y="${y}" width="${W}" height="${H}" rx="3" class="d-box${n.starts ? ' main' : ''}"/><text x="${x + 12}" y="${y + 23}" class="d-name">${esc(cut(n.title || n.path, 12))}</text><text x="${x + 12}" y="${y + 43}" class="d-id">${esc(cut(n.path, 26))}</text></g>`;
  }).join('');
  return `<svg viewBox="0 0 ${Math.round(width)} ${Math.round(height)}" class="dia screens" role="img" aria-label="${esc(label)}：${esc(nodes.map((n) => n.title || n.path).join('、'))}"><defs><marker id="fh" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="d-head"/></marker></defs>${lines}${boxes}</svg>`;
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
// An entry of plan.md as an address pattern, or null when it is not one (a batch, a mail).
export function entryPattern(entry) {
  const text = String(entry ?? '').trim();
  const method = text.match(METHOD)?.[1]?.toUpperCase() ?? null;
  const where = text.replace(METHOD, '').split(/[?#]/)[0].trim();
  if (!where.startsWith('/')) return null;
  const re = new RegExp(`^${where.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*')}/?$`, 'i');
  return { method, re };
}

// What the scenarios of a feature leave out: { entries: [{ entry, reached, manual }], unchecked: [{ id, step }], problems }.
// `entries` are the feature's entry points from plan.md.
export function findGaps(feature, oldRun, entries = []) {
  const runs = current(feature, oldRun);
  const seen = runs.flatMap(({ r }) => (r.pickles ?? []).flatMap((p) => [...(p.visits ?? []).map((v) => ({ method: 'GET', path: v.path })), ...(p.requests ?? [])]));
  const notRun = feature.scenarios.filter((s) => excludedOn(s, 'old'));
  const entryRows = entries.map((entry) => {
    const pattern = entryPattern(entry);
    if (!pattern) return { entry, reached: false, manual: true };
    const reached = seen.some((x) => pattern.re.test(x.path) && (!pattern.method || pattern.method === String(x.method).toUpperCase()));
    return { entry, reached, manual: false };
  });
  // A 結果 step that made no check passes on any system.
  const unchecked = [];
  for (const { s, r } of runs) {
    const kinds = stepKinds(s);
    const empty = new Set();
    for (const p of r.pickles ?? []) {
      if (p.status !== 'passed' || !Array.isArray(p.checks) || p.checks.length !== kinds.length) continue;
      kinds.forEach((k, i) => { if (k.kind === 'Outcome' && !p.checks[i]) empty.add(k.text); });
    }
    for (const step of empty) unchecked.push({ id: s.id, step });
  }
  const problems = [];
  for (const e of entryRows) {
    if (e.manual) continue;
    if (!e.reached) problems.push(`entry ${e.entry}: no scenario reached it on the old system${notRun.length ? ` (${notRun.map((s) => s.id).join(', ')} do not run there)` : ''}; write a scenario that goes there, or move the entry to the feature that does`);
  }
  for (const u of unchecked) problems.push(`${u.id}: the 結果 step 「${u.step}」 checked nothing (no expect), so it passes on any system; make its step definition check what it says`);
  if (!runs.length) problems.push(`${feature.id}: no run on the old system for the scenarios as they are now`);
  return { entries: entryRows, unchecked, problems };
}

// --- the old and the new run ------------------------------------------------------------

const lowerKeys = (row) => (row && typeof row === 'object' && !Array.isArray(row) ? Object.fromEntries(Object.entries(row).map(([k, v]) => [k.toLowerCase(), v])) : row);
const rowKey = (row) => { const r = lowerKeys(row); return JSON.stringify(r && typeof r === 'object' ? Object.keys(r).sort().map((k) => [k, r[k]]) : r); };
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

const requestSet = (p) => [...new Set((p?.requests ?? []).map((q) => `${q.method} ${q.path}`))];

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
      const flow = po && pn && !excludedOn(s, 'old') ? {
        paths: fo.map((f) => f.path).join(' → ') !== fn.map((f) => f.path).join(' → '),
        titles: fo.length === fn.length && fo.some((f, i) => (f.title || '') !== (fn[i].title || '')),
      } : { paths: false, titles: false };
      const ro2 = requestSet(po); const rn2 = requestSet(pn);
      const requests = po && pn && !excludedOn(s, 'old') ? { onlyOld: ro2.filter((x) => !rn2.includes(x)), onlyNew: rn2.filter((x) => !ro2.includes(x)) } : { onlyOld: [], onlyNew: [] };
      const data = po && pn && !excludedOn(s, 'old') ? dataDifferences(po.data, pn.data) : [];
      const differs = flow.paths || flow.titles || requests.onlyOld.length > 0 || requests.onlyNew.length > 0 || data.length > 0;
      return { values: sp.values, line: sp.line, old: po, new: pn, oldFlow: fo, newFlow: fn, flow, requests, data, differs };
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
        p.requests.onlyOld.length && `requests only on old: ${p.requests.onlyOld.join(', ')}`,
        p.requests.onlyNew.length && `requests only on new: ${p.requests.onlyNew.join(', ')}`,
        p.data.length && `data: ${p.data.map((d) => (d.what === 'snapshot' ? `snapshot (old: ${d.old}; new: ${d.new})` : `${d.table} ${d.what} ${d.old.length}/${d.new.length}`)).join(', ')}`,
      ].filter(Boolean);
      lines.push(`${c.s.id}${where}: ${what.join('; ')}`);
    }
  }
  return lines;
}

