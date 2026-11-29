#!/usr/bin/env node
// Every open finding of one change in one list, so that one fix task gets them
// all at once instead of one task per row. The checks of a change (crosscheck,
// omission check, walkthrough, consistency) and the person's change requests
// each find things to correct; fixing them one by one costs a subagent round
// (an analyst, then a checker) for each, while one analyst that fixes them all
// and one recheck wave give the same result in two rounds.
//
//   node findings.mjs --change <change> [--write] [--root DIR]
//
// Reads the change's crosscheck.md (rows not confirmed and not a question),
// coverage.md (gap, and rows without a verdict that holds), walkthrough.md (gap
// and vague), the consistency ledger (an extract's links with a conflict,
// duplicate or term row; questions are the person's, and unclear rows are
// listed under `questions` for the orchestrator to ask) and review.md (each
// fix: line no fixed: line answers yet). Never the analysts' notes.
// `recheck` lists what needs a checker again: the requirements and screens
// whose text changed since their crosscheck row (or that have no row, or a row
// without its code), and the consistency links with no row or a row checked
// on other specs. `gate` lists what gate.mjs review still finds apart from the
// person's review; `done` is true only when every list is empty.
//
// --write puts the list in openspec/spec-relay/work/<change>/findings/<n>.md
// (the next free number), the file a fix task names, and prints its path
// instead of the list; without it nothing is written. Prints { ok, change,
// counts, total, done, findings | file, recheck, questions?, gate?, problems? }
// as JSON; ok is false only when the change does not exist. Exit code 0, 1
// when the change is missing, 2 on bad usage.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readIf, tableRows, plain, norm, changeSchema, reviewRemarks, openFixes, checkReview, itemCodes, crosscheckStamps, REMARK } from './gate.mjs';
import { items as draftItems } from './draft.mjs';
import { readLedger } from './sites.mjs';
import { walkthroughRows } from './walkthrough.mjs';
import { items as consistencyItems, ledgerRows, pairKey, topicKey, LEDGER } from './consistency.mjs';

const WORK = 'openspec/spec-relay/work';
const stripComments = (text) => String(text ?? '').replace(/<!--[\s\S]*?-->/g, '').trim();
// A verdict that holds as the gate reads it: the whole cell, not its first word
// ("confirmed, but ..." is not confirmed). A question names its Q id, except in
// the survey, where the person decides the row with C2.
// Amend and port crosschecks hold only when confirmed, as their gates read them.
const settled = (cell, schema) => {
  const v = plain(stripComments(cell)).toLowerCase().replace(/[.。]$/, '').trim();
  if (v === 'confirmed') return true;
  if (schema === 'spec-relay-survey') return v === 'question';
  if (schema === 'spec-relay-extract') return /^question\s+q0*\d+$/.test(v);
  return false;
};

// Crosscheck rows (extract, amend, port: | Item | Verdict | Evidence |; survey:
// | Path | Verdict | Evidence |) that need a correction: not confirmed, and not
// left to the person as a question.
function crosscheckFindings(dir, schema, problems) {
  const text = readIf(path.join(dir, 'crosscheck.md'), problems);
  if (text === null) return [];
  return tableRows(text).filter(([item = '']) => stripComments(item)).flatMap(([item = '', verdict = '', evidence = '']) => {
    if (settled(verdict, schema)) return [];
    return [{ from: 'crosscheck', key: stripComments(item), verdict: stripComments(verdict) || 'blank', evidence: stripComments(evidence) }];
  });
}

// The requirements and screens of an extract or an amendment that need a
// checker (again): no crosscheck row (extract), a row without the code of the
// text it judged, or a code that is no longer the text's. A fix that changed a
// requirement shows up here whatever the analyst's report says.
function crosscheckRecheck(root, change, dir, schema, problems) {
  if (schema !== 'spec-relay-extract' && schema !== 'spec-relay-amend') return [];
  const listed = draftItems(root, change);
  const text = readIf(path.join(dir, 'crosscheck.md'), problems);
  const codes = itemCodes(dir);
  const stamps = crosscheckStamps(text ?? '');
  const rows = new Set(tableRows(text ?? '').map(([item = '']) => item).map((item) => {
    const id = plain(item).match(/^([RS])\d+\b/i);
    return id ? `${id[1].toUpperCase()}|${norm(plain(item).replace(/^[RS]\d+\b(?:[.:)-]|\s+(?:[:)]|[.-](?=\s|$)))?\s*/i, ''))}` : null;
  }).filter(Boolean));
  const out = [];
  for (const numbered of [...(listed.requirements ?? []), ...(listed.screens ?? [])]) {
    const letter = numbered[0];
    const key = `${letter}|${norm(numbered.replace(/^[RS]\d+\s+/, ''))}`;
    if (!rows.has(key)) { if (schema === 'spec-relay-extract') out.push({ from: 'crosscheck', item: numbered, status: 'missing' }); continue; }
    const stamp = stamps.get(key);
    if (!stamp) out.push({ from: 'crosscheck', item: numbered, status: 'no code' });
    else if (stamp !== codes.get(key)) out.push({ from: 'crosscheck', item: numbered, status: 'changed' });
  }
  return out;
}

// Sites judged a gap, with a verdict the gate cannot read, or with none. A site
// with no row is not listed here: it needs a checker first (gate.mjs review names it).
function coverageFindings(root, dir, problems) {
  if (!fs.existsSync(path.join(dir, 'coverage.md'))) return [];
  let rows;
  try { ({ rows } = readLedger(root, dir, [])); } catch (error) { problems.push(`could not read coverage.md: ${error.message}`); return []; }
  return [...rows.values()].flatMap((row) => (['gap', 'invalid', 'blank'].includes(row.parsed.kind)
    ? [{ from: 'coverage', key: stripComments(row.site), verdict: stripComments(row.verdict) || 'blank', evidence: stripComments(row.evidence) }]
    : []));
}

function walkthroughFindings(dir, problems) {
  const text = readIf(path.join(dir, 'walkthrough.md'), problems);
  if (text === null) return [];
  return walkthroughRows(text).flatMap((row) => (['gap', 'vague', 'invalid', 'blank'].includes(row.parsed.kind)
    ? [{ from: 'walkthrough', key: row.entry, behavior: row.behavior, verdict: stripComments(row.verdict) || 'blank', evidence: row.evidence }]
    : []));
}

// The links of an extract whose row says the two specs disagree. A question
// row is the person's, an accepted one is decided; stale and missing links go
// to `recheck`, since they need a checker, not a correction. An `unclear` row
// goes to `questions`: the orchestrator moves it to questions.md, since only
// the person can say which side is meant.
function consistencyFindings(root, change, problems) {
  const none = { findings: [], recheck: [], questions: [] };
  if (!/^extract-/.test(change)) return none;
  let listed;
  try { listed = consistencyItems(root, { change }); } catch (error) { problems.push(`could not list the consistency links: ${error.message}`); return none; }
  const rows = ledgerRows(readIf(path.join(root, LEDGER), problems) ?? '');
  const { findings, recheck, questions } = { findings: [], recheck: [], questions: [] };
  for (const link of listed.links ?? []) {
    if (link.status === 'missing' || link.status === 'stale') { recheck.push({ from: 'consistency', pair: link.pair, topic: link.topic, status: link.status }); continue; }
    if (link.status !== 'open') continue;
    const row = rows.get(`${pairKey(link.pair)}|${topicKey(link.topic)}`);
    const kind = row?.parsed.kind;
    if (kind === 'unclear') {
      questions.push({ from: 'consistency', key: `${link.pair}, ${link.topic}`, verdict: kind, evidence: row.evidence });
    } else if (['conflict', 'duplicate', 'term'].includes(kind)) {
      findings.push({ from: 'consistency', key: `${link.pair}, ${link.topic}`, verdict: kind, evidence: row.evidence });
    } else if (kind !== 'question' && kind !== 'accepted') {
      // A consistent row whose evidence names no requirement: the checker looks again.
      recheck.push({ from: 'consistency', pair: link.pair, topic: link.topic, status: 'open' });
    }
  }
  return { findings, recheck, questions };
}

// The notes under each item of review.md, in order, each with the lines indented
// under it (a request the person wrote over several lines).
function notesByItem(text) {
  const lines = String(text ?? '').replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\r\n]/g, ' ')).split(/\r?\n/);
  const items = [];
  let item = null;
  let note = null;
  let fenced = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; item = null; note = null; continue; }
    if (fenced) continue;
    const box = line.match(/^\s*(?:[-*+]|\d+[.)])\s+\[.?\]\s*(.*)$/);
    // As reviewRemarks reads them: only a box whose text starts with an id is an item.
    if (box) { item = /^[A-Za-z]\d+\b/.test(plain(box[1])) ? [] : null; if (item) items.push(item); note = null; continue; }
    if (/^#{1,6}\s/.test(line)) { item = null; note = null; continue; }
    if (!item) continue;
    const r = line.match(REMARK);
    if (r) { note = { kind: r[1].toLowerCase(), text: r[2].trim(), indent: line.search(/\S/) }; item.push(note); continue; }
    // Every deeper line under a note is part of it, nested bullets too.
    if (note && line.trim() && line.search(/\S/) > note.indent) { note.text = `${note.text} ${line.trim()}`.trim(); continue; }
    if (line.trim() && !/^\s/.test(line)) { item = null; note = null; }
  }
  return items;
}

// The person's change requests that no fixed: line answers yet (each fixed:
// answers the oldest fix: above it still open, as the gate reads them), with the
// lines under each, so none of their words is lost.
function reviewFindings(dir, problems) {
  const text = readIf(path.join(dir, 'review.md'), problems);
  if (text === null) return [];
  const items = reviewRemarks(text);
  const notes = notesByItem(text);
  // When the two readings disagree, the gate's notes (without the lines under them) are used.
  const fallback = notes.length !== items.length || notes.some((list, i) => list.length !== items[i].remarks.length);
  return items.flatMap((item, i) => openFixes(item.remarks).map((at) => ({ from: 'review', key: item.id, verdict: 'fix', evidence: fallback ? item.remarks[at].text : notes[i][at].text })));
}

export function findings(root, change) {
  const dir = path.join(root, 'openspec/changes', change);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(change) || !fs.existsSync(dir)) {
    return { ok: false, change, problems: [`no active change ${change} under openspec/changes/`] };
  }
  const schema = changeSchema(dir);
  const problems = [];
  const consistency = consistencyFindings(root, change, problems);
  const list = [
    ...crosscheckFindings(dir, schema, problems),
    ...(schema === 'spec-relay-extract' ? coverageFindings(root, dir, problems) : []),
    ...walkthroughFindings(dir, problems),
    ...consistency.findings,
    ...reviewFindings(dir, problems),
  ];
  const recheck = [...crosscheckRecheck(root, change, dir, schema, problems), ...consistency.recheck];
  const counts = {};
  for (const f of list) counts[f.from] = (counts[f.from] ?? 0) + 1;
  // What else the gate still finds, apart from the person's own review (ticks,
  // fix and hold notes, the reviewer's name): an artifact the checks left
  // incomplete. `done` needs none of it.
  const PERSON = /^(not ticked:|fix requested and not answered:|on hold:|review\.md names no reviewer|review\.md has no checklist items)/;
  const gate = ['spec-relay-extract', 'spec-relay-amend', 'spec-relay-survey'].includes(schema) ? checkReview(root, change).problems.filter((p) => !PERSON.test(p)) : [];
  // done: nothing to fix, to check again, to ask or to complete; run it after
  // the fix task returns, since a fix that changes the spec makes rows stale.
  const done = list.length === 0 && recheck.length === 0 && consistency.questions.length === 0 && gate.length === 0 && problems.length === 0;
  return {
    ok: true, change, schema, counts, total: list.length, done, findings: list, recheck,
    ...(consistency.questions.length ? { questions: consistency.questions } : {}),
    ...(gate.length ? { gate: gate.length > 20 ? [...gate.slice(0, 20), `...and ${gate.length - 20} more`] : gate } : {}),
    ...(problems.length ? { problems } : {}),
  };
}

const TITLES = {
  crosscheck: 'Crosscheck (crosscheck.md): the text and the code disagree, or the code does more',
  coverage: 'Omission check (coverage.md): behavior of these sites is in no requirement',
  walkthrough: 'Walkthrough (walkthrough.md): behavior met from an entry point that no scenario states, or states loosely',
  consistency: `Consistency (${LEDGER}): this spec and another capability's disagree where they meet`,
  review: "The person's change requests (fix: lines in review.md)",
};
const cell = (s) => String(s ?? '').replace(/\r?\n/g, ' ').trim();

// The list as the file a fix task reads.
export function findingsText(result, n) {
  const out = [
    `# Findings ${n} for ${result.change}`,
    '',
    'Correct every finding below in one pass, in the files the task names. Add a new requirement',
    'at the END of the spec, so the numbers other rows use stay the same. When you think a finding',
    'is wrong, change nothing for it and say why in your report. Change only what a finding asks and',
    'keep every other line as it is. Report, per finding, what you changed, and every requirement or',
    'screen whose text you changed, added or renamed.',
    '',
  ];
  for (const from of Object.keys(TITLES)) {
    const group = result.findings.filter((f) => f.from === from);
    if (!group.length) continue;
    out.push(`## ${TITLES[from]}`, '');
    for (const f of group) {
      const what = f.behavior ? ` - ${cell(f.behavior)}` : '';
      out.push(`- \`${cell(f.key).replace(/^`+|`+$/g, '')}\`${what} - **${cell(f.verdict)}**${f.evidence ? `: ${cell(f.evidence)}` : ''}`);
    }
    out.push('');
  }
  return out.join('\n');
}

export function writeFindings(root, result) {
  const dir = path.join(root, WORK, result.change, 'findings');
  fs.mkdirSync(dir, { recursive: true });
  const used = fs.readdirSync(dir).map((f) => f.match(/^(\d+)\.md$/)?.[1]).filter(Boolean).map(Number);
  const n = (used.length ? Math.max(...used) : 0) + 1;
  const file = path.join(dir, `${String(n).padStart(2, '0')}.md`);
  fs.writeFileSync(file, findingsText(result, n), 'utf8');
  return path.relative(root, file).split(path.sep).join('/');
}

export function main(argv) {
  const opts = { root: process.cwd(), write: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--write') { opts.write = true; continue; }
    const key = { '--change': 'change', '--root': 'root' }[argv[i]];
    if (!key || argv[i + 1] === undefined) return usage();
    opts[key] = argv[i + 1];
    i += 1;
  }
  if (!opts.change) return usage();
  if (!fs.existsSync(path.join(opts.root, 'openspec'))) {
    console.error(`findings: no openspec/ folder in ${path.resolve(opts.root)}. Run this from the repository root or pass --root DIR.`);
    return 2;
  }
  const result = findings(opts.root, opts.change);
  let out = result;
  // With --write the list is in the file: the orchestrator passes its path on and keeps the counts.
  if (result.ok && opts.write && result.total) { const { findings: _list, ...rest } = result; out = { ...rest, file: writeFindings(opts.root, result) }; }
  console.log(JSON.stringify(out, null, 2));
  return result.ok ? 0 : 1;
}

function usage() {
  console.error('Usage: node findings.mjs --change NAME [--write] [--root DIR]');
  return 2;
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (invokedDirectly()) process.exitCode = main(process.argv.slice(2));
