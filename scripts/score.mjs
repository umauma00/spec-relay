#!/usr/bin/env node
// An evaluation set: a measure of the new system from outside (docs/EVALUATION.md).
//
// The set is a folder outside the repository the new system is built in, made
// from the old system alone, by someone who neither wrote the spec nor writes
// the new code:
//   <set>/inputs/<name>.jsonl   the requests (http.mjs's format, docs/COMPARE.md)
//   <set>/cases/<name>.jsonl    what the old system answered (compare.mjs's cases)
//   <set>/cases/rules.json      what may differ (compare.mjs's rules), optional
//   <set>/scores.jsonl          one line per run, written here
// No step of the migration needs it and no gate reads it: it tells how good a
// result is, however that result was made (this kit, another way of working, a
// newer model), so two ways of working can be compared on the same cases.
//
//   node score.mjs record --set DIR --base URL [--charset NAME] [--allow-host HOST] [--request-seconds N]
//        sends the requests of every inputs file, in name order, to the RUNNING
//        old system (a test copy) and writes the cases; each file starts signed out
//   node score.mjs run --set DIR --driver "COMMAND" [--cwd DIR] [--label NAME] [--note TEXT] [--timeout-minutes N]
//        runs the cases through the new system (COMMAND as compare.mjs's --driver,
//        in --cwd: the folder of the new system, default here), prints the score
//        and, for each case that differs, its request and the differences, and
//        adds one line to scores.jsonl
//   node score.mjs list --set DIR
//        the runs so far
//
// Exits 0 when every case matches (record: every file was recorded), 1 when
// not, 2 on bad usage. It reads no OpenSpec file and loads no gate.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compare, parseOptions, readCases } from './compare.mjs';
import { parseHttpOptions, readInputs, record } from './http.mjs';
import { stopAllOnSignal } from './run.mjs';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SCORES = 'scores.jsonl';
const SHOW_CASES = 20;
const SHOW_DIFFS = 5;
const SHOW_INPUT = 4000;
const USAGE = [
  'Usage: node score.mjs record --set DIR --base URL [--charset NAME] [--allow-host HOST] [--request-seconds N]',
  '       node score.mjs run --set DIR --driver "COMMAND" [--cwd DIR] [--label NAME] [--note TEXT] [--timeout-minutes N]',
  '       node score.mjs list --set DIR',
].join('\n');

const kitVersion = () => { try { return JSON.parse(fs.readFileSync(path.join(KIT, 'package.json'), 'utf8')).version; } catch { return 'unknown'; } };
const posix = (p) => p.split(path.sep).join('/');
const jsonlFiles = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && /\.jsonl$/i.test(e.name)).map((e) => e.name).sort(); } catch { return []; } };
const oneLine = (text) => typeof text === 'string' && !/[\r\n]/.test(text);

// Whether `dir` is `parent` or inside it.
export function isInside(dir, parent) {
  const rel = path.relative(parent, dir);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

// --- options ----------------------------------------------------------------

const OPTIONS = {
  record: { '--set': 'set', '--base': 'base', '--charset': 'charset', '--allow-host': 'allow', '--request-seconds': 'seconds' },
  run: { '--set': 'set', '--driver': 'driver', '--cwd': 'cwd', '--label': 'label', '--note': 'note', '--timeout-minutes': 'timeout' },
  list: { '--set': 'set' },
};

// The options of a mode, or { problem }. `http` holds record's options as
// http.mjs takes them (several --allow-host stay several).
export function parseScoreOptions(argv, mode) {
  const opts = { http: [] };
  for (let i = 0; i < argv.length; i += 2) {
    const key = OPTIONS[mode]?.[argv[i]];
    if (!key || argv[i + 1] === undefined) return { problem: `unknown or incomplete option ${argv[i]}` };
    if (mode === 'record' && key !== 'set') opts.http.push(argv[i], argv[i + 1]);
    else opts[key] = argv[i + 1];
  }
  if (!opts.set) return { problem: 'no --set folder' };
  if (mode === 'run') {
    if (!opts.driver) return { problem: 'run needs --driver "<command>" (as compare.mjs takes it), which runs the cases through the new system' };
    for (const key of ['label', 'note']) if (opts[key] !== undefined && (!oneLine(opts[key]) || opts[key].length > 200)) return { problem: `--${key} is one line of at most 200 characters` };
    const checked = parseOptions(['--cases', 'cases', '--driver', opts.driver, ...(opts.timeout !== undefined ? ['--timeout-minutes', opts.timeout] : [])]);
    if (checked.problem) return { problem: checked.problem };
  }
  if (mode === 'record') {
    // The inputs and the output are named per file later; the rest is checked now.
    const checked = parseHttpOptions([...opts.http, '--inputs', 'inputs/x.jsonl', '--out', 'cases/x.jsonl'], 'record');
    if (checked.problem) return { problem: checked.problem };
  }
  return opts;
}

// --- recording ----------------------------------------------------------------

// Records every inputs file of the set from the old system:
// { ok, recorded: [summary], problems, notes }. It stops at the first file
// that fails: a later file would be recorded on data the failed one left half changed.
export async function recordSet({ set, http = [] }, { cwd = process.cwd(), send = fetch, env = process.env } = {}) {
  const dir = path.resolve(cwd, set);
  const files = jsonlFiles(path.join(dir, 'inputs'));
  if (!files.length) return { ok: false, recorded: [], notes: [], problems: [`no *.jsonl files in ${posix(path.join(set, 'inputs'))}: write the requests there first (docs/EVALUATION.md)`] };
  // compare.mjs reads the cases folder as one: an id used in two files would
  // make the whole set unreadable, after the old system's data was changed.
  const seen = new Map();
  const twice = [];
  for (const name of files) {
    let text = '';
    try { text = fs.readFileSync(path.join(dir, 'inputs', name), 'utf8'); } catch { continue; }
    for (const c of readInputs(text, name, [])) {
      if (seen.has(c.id) && seen.get(c.id) !== name) twice.push(`the id ${c.id} is in inputs/${seen.get(c.id)} and in inputs/${name}: an id names one request of the whole set (write ${name.replace(/\.jsonl$/i, '')}-${c.id}, for example)`);
      else seen.set(c.id, name);
    }
  }
  if (twice.length) return { ok: false, recorded: [], notes: [], problems: [...twice.slice(0, SHOW_CASES), 'no request was sent'] };
  const recorded = [];
  for (const name of files) {
    const opts = parseHttpOptions([...http, '--inputs', `inputs/${name}`, '--out', `cases/${name}`], 'record');
    if (opts.problem) return { ok: false, recorded, notes: [], problems: [opts.problem] };
    const result = await record(opts, { cwd: dir, send, env });
    if (!result.ok) {
      const left = files.slice(files.indexOf(name) + 1);
      return { ok: false, recorded, notes: [], problems: [...result.problems, `inputs/${name} was not recorded (${result.count} of its requests were answered)${left.length ? `; not tried after it: ${left.join(', ')}` : ''}. Put the old system's database back to its starting state before recording again`] };
    }
    recorded.push(result.summary);
  }
  // Cases may also come from elsewhere (production records), so a file without inputs is only named.
  const notes = jsonlFiles(path.join(dir, 'cases')).filter((name) => !files.includes(name)).map((name) => `cases/${name} has no inputs file: it was left as it is`);
  return { ok: true, recorded, notes, problems: [] };
}

// --- scoring --------------------------------------------------------------------

// The lines of scores.jsonl: { entries, unread } (lines that are not JSON objects are counted, not read).
export function readScores(dir) {
  let text = '';
  try { text = fs.readFileSync(path.join(dir, SCORES), 'utf8'); } catch { return { entries: [], unread: 0 }; }
  const entries = [];
  let unread = 0;
  for (const line of text.replace(/^﻿/, '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line);
      if (value && typeof value === 'object' && !Array.isArray(value)) entries.push(value); else unread += 1;
    } catch { unread += 1; }
  }
  return { entries, unread };
}

const percent = (passed, count) => (count > 0 ? Math.floor((passed / count) * 1000) / 10 : 0);
const shortInput = (input) => { const text = JSON.stringify(input) ?? 'undefined'; return text.length > SHOW_INPUT ? `${text.slice(0, SHOW_INPUT)}... (${text.length} characters)` : text; };

// Runs the set's cases through the new system and adds the result to
// scores.jsonl: { ok, exitCode, text, entry }. Nothing runs and nothing is
// added when the set holds no cases or cannot be read whole.
export async function score({ set, driver, cwd = process.cwd(), label = '', note = '', timeoutMs, now = new Date(), compareWith = compare }) {
  const dir = path.resolve(cwd, set);
  const casesDir = path.join(dir, 'cases');
  // The set as it is, apart from the driver's map (compare's own hash holds the map too).
  const readProblems = [];
  const read = readCases(casesDir, readProblems, dir);
  const byId = new Map(read.cases.map((c) => [c.id, c]));
  const lines = [];
  if (read.cases.length === 0) {
    lines.push(`score: nothing to score in ${posix(path.join(set, 'cases'))}`);
    for (const p of readProblems.slice(0, SHOW_CASES)) lines.push(`problem: ${p}`);
    lines.push('The cases are what the old system answered: record them first (node score.mjs record --set <set> --base <address of the old system>), or put recorded cases into the cases folder');
    return { ok: false, exitCode: 1, text: lines.join('\n'), entry: null };
  }
  // A set that cannot be read whole is no measure: nothing runs and no run is kept.
  if (readProblems.length) {
    lines.push('score: the set cannot be read, so nothing was scored');
    for (const p of readProblems.slice(0, SHOW_CASES)) lines.push(`problem: ${p}`);
    if (readProblems.length > SHOW_CASES) lines.push(`...and ${readProblems.length - SHOW_CASES} more problems`);
    return { ok: false, exitCode: 1, text: lines.join('\n'), entry: null };
  }
  const r = await compareWith({ cases: casesDir, driver, cwd, timeoutMs });
  const inside = isInside(dir, path.resolve(cwd));
  // compare names the case files from --cwd; what goes back to whoever builds
  // the new system names them inside the set, never where the set is.
  const from = posix(path.relative(path.resolve(cwd), casesDir));
  const local = (text) => (from && from !== 'cases' ? String(text).split(`${from}/`).join('cases/') : String(text));
  const entry = {
    at: now.toISOString(), label, ...(note ? { note } : {}),
    count: r.count, passed: r.passed, differ: r.failed.length, problems: r.problems.length,
    failed: r.failed.map((f) => f.id), set: read.sha256, rules: r.rules ?? [], driver, seconds: r.seconds,
    ...(r.timedOut ? { timedOut: true } : {}), ...(inside ? { inside: true } : {}), kit: kitVersion(),
  };
  lines.push(`score: ${r.passed} of ${r.count} cases match (${percent(r.passed, r.count)}%)${label ? `, label "${label}"` : ''}`);
  if (inside) lines.push(`warning: the set is inside ${posix(path.resolve(cwd))}, where the new system is built: whoever builds it can read the requests and the expected answers. Keep the set in a folder outside it`);
  if (r.rules?.length) lines.push(`rules: ${r.rules.join('; ')}`);
  for (const p of r.problems.slice(0, SHOW_CASES)) lines.push(`problem: ${local(p)}`);
  if (r.problems.length > SHOW_CASES) lines.push(`...and ${r.problems.length - SHOW_CASES} more problems`);
  for (const f of r.failed.slice(0, SHOW_CASES)) {
    const c = byId.get(f.id);
    lines.push(`case ${f.id} (${c ? `${c.file}:${c.line}` : local(`${f.file}:${f.line}`)}):`);
    lines.push(`  request: ${shortInput(c?.input)}`);
    for (const d of f.diffs.slice(0, SHOW_DIFFS)) lines.push(`  ${d.path}: the old system gave ${d.expected}, the new one ${d.actual}${d.what ? ` (${d.what})` : ''}`);
    if (f.diffs.length > SHOW_DIFFS) lines.push(`  ...and ${f.diffs.length - SHOW_DIFFS} more differences`);
  }
  if (r.failed.length > SHOW_CASES) lines.push(`...and ${r.failed.length - SHOW_CASES} more cases differ`);
  if (r.output) lines.push('driver output (last lines):', r.output.replace(/\s+$/, '').split(/\r?\n/).slice(-20).join('\n'));
  try {
    fs.appendFileSync(path.join(dir, SCORES), `${JSON.stringify(entry)}\n`);
  } catch (error) {
    lines.push(`problem: the score was not added to ${SCORES} (${error.code ?? error.message})`);
    return { ok: false, exitCode: 1, text: lines.join('\n'), entry };
  }
  return { ok: r.ok, exitCode: r.ok ? 0 : 1, text: lines.join('\n'), entry };
}

// --- the runs so far ----------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');
const localTime = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? String(iso ?? '') : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

// The runs of a set as text. A run on other cases than the set holds now is
// marked: its score answers another question.
export function listScores(set, { cwd = process.cwd() } = {}) {
  const dir = path.resolve(cwd, set);
  const { entries, unread } = readScores(dir);
  if (!entries.length) return `score: no runs yet in ${posix(path.join(set, SCORES))}${unread ? ` (${unread} lines of it could not be read)` : ''}`;
  const current = readCases(path.join(dir, 'cases'), [], dir).sha256;
  const rows = entries.map((e) => {
    const other = e.set !== current;
    return {
      when: localTime(e.at), label: e.label || '(no label)', score: `${e.passed}/${e.count}`, percent: `${percent(e.passed, e.count)}%`,
      set: `${String(e.set ?? '').slice(0, 8)}${other ? '*' : ''}`, other,
      notes: [e.problems ? `${e.problems} problems` : '', e.rules?.length ? `loosened: ${e.rules.join('; ')}` : '', e.inside ? 'set inside the work folder' : '', e.note ?? ''].filter(Boolean).join(' / '),
    };
  });
  const width = (key, head) => Math.max(head.length, ...rows.map((row) => row[key].length));
  const columns = [['when', 'when'], ['label', 'label'], ['score', 'score'], ['percent', '%'], ['set', 'set']];
  const widths = Object.fromEntries(columns.map(([key, head]) => [key, width(key, head)]));
  const line = (cells, notes) => `${columns.map(([key], i) => cells[i].padEnd(widths[key])).join('  ')}${notes ? `  ${notes}` : ''}`.trimEnd();
  const out = [line(columns.map(([, head]) => head), 'notes'), ...rows.map((row) => line(columns.map(([key]) => row[key]), row.notes))];
  if (rows.some((row) => row.other)) out.push('* scored on other cases than the set holds now: do not compare it with the others');
  if (unread) out.push(`${unread} lines of ${SCORES} could not be read`);
  return out.join('\n');
}

// --- CLI -----------------------------------------------------------------------------

export async function main(argv) {
  const mode = argv[0];
  const usage = (problem) => { if (problem) console.error(`score: ${problem}`); console.error(USAGE); return 2; };
  if (!OPTIONS[mode]) return usage();
  const opts = parseScoreOptions(argv.slice(1), mode);
  if (opts.problem) return usage(opts.problem);
  const dir = path.resolve(opts.set);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return usage(`the set folder ${opts.set} does not exist`);
  if (mode === 'list') { console.log(listScores(opts.set)); return 0; }
  if (mode === 'record') {
    const result = await recordSet(opts);
    for (const summary of result.recorded) console.log(`score: ${summary}`);
    for (const note of result.notes) console.log(`score: ${note}`);
    for (const p of result.problems) console.error(`score: ${p}`);
    return result.ok ? 0 : 1;
  }
  stopAllOnSignal();
  const cwd = path.resolve(opts.cwd ?? process.cwd());
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return usage(`the --cwd folder ${opts.cwd} does not exist`);
  const result = await score({ set: dir, driver: opts.driver, cwd, label: opts.label ?? '', note: opts.note ?? '', timeoutMs: opts.timeout ? Number(opts.timeout) * 60000 : undefined });
  console.log(result.text);
  return result.exitCode;
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (invokedDirectly()) Promise.resolve(main(process.argv.slice(2))).then((code) => { process.exitCode = code; });
