#!/usr/bin/env node
// Merges the table rows that parallel subagents wrote into part files into one
// artifact table, so the orchestrator never has to read and copy them itself.
//
//   node merge.mjs --into <artifact.md> --parts <file-or-folder> [--parts ...] [--clean] [--root DIR]
//
// Used for the survey's inventory.md and crosscheck.md (rows keyed by path),
// for crosscheck.md of the other changes (a table whose first column is `Item`,
// rows keyed by R<n> / S<n>), for coverage.md (keyed by site), and for an
// extract's walkthrough.md (any number of rows per entry point: the rows one
// merge brings for an entry point, from all its parts together, replace all the
// rows that entry point had; merge each wave of checkers on its own). A port
// change's crosscheck.md also gets a stamp with the hash of the target code it
// was merged on (`<!-- spec-relay: code checked sha256:... -->`), which
// gate.mjs port-done compares with the code as it is; each row of an extract's
// or an amendment's crosscheck.md gets the code of the requirement or screen
// text it judged (`<!-- item ... -->`), which gate.mjs review compares.
// - --into is an artifact of an active change: openspec/changes/<change>/<name>.md,
//   never review.md. When it does not exist yet, it starts from the change
//   schema's template of the same name. Its first table keeps its header and the
//   text around it.
// - --parts are files or folders under openspec/spec-relay/work/. A folder means
//   every .md file directly in it, in name order with numbers compared as
//   numbers (02 < 02-recheck < 10), so a later file wins. Every table in a part
//   is read; its header must match the artifact's.
// - A part row replaces the row with the same key and adds new keys; rows are
//   sorted by key. One R<n> or S<n> with two different names is a problem (the
//   numbering moved), not a replacement.
// - Extra cells in a row (an unescaped `|` in the last cell) are kept in the
//   last cell, escaped.
// - --clean deletes the part files that were merged, and folders left empty.
//
// Prints { ok, into, rows, added, replaced, parts, problems } as JSON; exits 0
// when ok, 1 when something could not be used (nothing is written or deleted
// then), 2 on bad usage. Files may use CRLF line endings and a UTF-8 BOM;
// UTF-16 files are rejected.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readIf, changeSchema, plain, norm, targetHash, CODE_STAMP, inventoryRows, ITEM_STAMP, itemCodes, itemKey, openWaves } from './gate.mjs';
import { surveyRowStamp, ROW_STAMP } from './coverage.mjs';
import { WALK_HEADER, parseWalkVerdict } from './walkthrough.mjs';
import { LEDGER, LEDGER_HEADER, LEDGER_TEMPLATE, PAIR_STAMP, TOPIC, pairKey, topicKey, validCodes, parseVerdict, ledgerRows } from './consistency.mjs';

const SEPARATOR = /^\s*\|?\s*:?-{2,}/;
const cellsOf = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
const visible = (cell) => cell.replace(/<!--[\s\S]*?-->/g, '').trim();
const ID = /^([RS])(\d+)\b(?:[.:)-]|\s+(?:[:)]|[.-](?=\s|$)))?\s*(.*)$/i;
const WORK = 'openspec/spec-relay/work';
const collator = new Intl.Collator('en', { numeric: true });

// Every table in the text, outside code fences: where it starts and ends (line
// indexes), its header cells and its row lines.
export function tables(lines) {
  const found = [];
  let fenced = false;
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (/^\s*(```|~~~)/.test(lines[i])) { fenced = !fenced; continue; }
    if (fenced || !/^\s*\|/.test(lines[i]) || !SEPARATOR.test(lines[i + 1])) continue;
    let end = i + 2;
    while (end < lines.length && /^\s*\|/.test(lines[end])) end += 1;
    found.push({ start: i, end, header: lines[i].trim(), separator: lines[i + 1].trim(), names: cellsOf(lines[i]).map(norm), rows: lines.slice(i + 2, end).map((l) => l.trim()) });
    i = end - 1;
  }
  return found;
}

// Rows of a crosscheck table (first column `Item`) are keyed by R<n> / S<n>, so a
// recheck that changes the evidence replaces the row; other tables by their
// first cell read as a path (forward slashes, no leading ./, any letter case).
export function rowKey(line, byId) {
  const cell = visible(cellsOf(line)[0] ?? '');
  const id = byId ? plain(cell).match(ID) : null;
  if (id) return { key: `${id[1].toUpperCase()}${Number(id[2])}`, name: norm(id[3]) };
  // Paths keep every character (my_module.php, [id].tsx, (shop)/page.tsx), as gate.mjs reads them,
  // but not their letter case (Windows): the path part of a site id (path:symbol) is compared
  // without case, its symbol with case.
  const site = cell.replace(/^`(.*)`$/, '$1').trim();
  const colon = site.indexOf(':');
  const where = (colon < 0 ? site : site.slice(0, colon)).replace(/\\/g, '/').replace(/^(\.\/)+/, '').toLowerCase();
  return { key: colon < 0 ? where : `${where}${site.slice(colon)}`, name: null };
}

const isPlaceholder = (line) => cellsOf(line).every((c) => visible(c) === '');

export function compareKeys(a, b) {
  const x = a.match(/^([RS])(\d+)$/), y = b.match(/^([RS])(\d+)$/);
  if (x && y) return x[1] === y[1] ? Number(x[2]) - Number(y[2]) : (x[1] < y[1] ? -1 : 1);
  if (x || y) return x ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

// `rel` of `file` inside `dir`, or null when it is not strictly inside.
function inside(dir, file) {
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  return rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? null : rel;
}

function partFiles(root, entry, problems) {
  const full = path.resolve(root, entry);
  let stat;
  try { stat = fs.statSync(full); } catch { problems.push(`part not found: ${entry}`); return []; }
  if (stat.isFile()) return [full];
  return fs.readdirSync(full, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
    .map((e) => e.name)
    .sort((a, b) => collator.compare(a.replace(/\.md$/i, ''), b.replace(/\.md$/i, '')))
    .map((name) => path.join(full, name));
}

// The row with its cells fitted to the table: surplus cells (an unescaped `|`
// in the last cell) are joined back into the last one.
function fitted(row, columns) {
  const raw = row.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/);
  if (raw.length <= columns) return { row, ok: raw.length === columns };
  const last = raw.slice(columns - 1).join('|').replace(/(?<!\\)\|/g, '\\|').trim();
  return { row: `| ${[...raw.slice(0, columns - 1).map((c) => c.trim()), last].join(' | ')} |`, ok: true };
}

// The ledger's path, with the letter case Windows ignores (and other systems do not).
const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
const isLedger = (root, into) => fold(path.resolve(root, into)) === fold(path.resolve(root, LEDGER));

function checkPaths(root, into, parts) {
  const problems = [];
  if (isLedger(root, into)) {
    for (const entry of parts) {
      if (!inside(path.join(root, WORK), path.resolve(root, entry))) problems.push(`--parts must be under ${WORK}/: ${entry}`);
    }
    return problems;
  }
  const rel = inside(path.join(root, 'openspec/changes'), path.resolve(root, into));
  const segs = rel ? rel.split(path.sep) : [];
  if (segs.length !== 2 || segs[0] === 'archive' || !segs[1].toLowerCase().endsWith('.md') || segs[1].toLowerCase() === 'review.md') {
    problems.push(`--into must be an artifact of an active change, openspec/changes/<change>/<name>.md (not review.md), or ${LEDGER}: ${into}`);
  } else if (!fs.existsSync(path.join(root, 'openspec/changes', segs[0]))) {
    problems.push(`no active change ${segs[0]}: create it with "node <kit>/scripts/openspec.mjs new change" first`);
  } else if (fs.existsSync(path.resolve(root, into)) && !fs.statSync(path.resolve(root, into)).isFile()) {
    problems.push(`--into is a folder: ${into}`);
  }
  for (const entry of parts) {
    if (!inside(path.join(root, WORK), path.resolve(root, entry))) problems.push(`--parts must be under ${WORK}/: ${entry}`);
  }
  return problems;
}

function templateFor(root, into) {
  if (isLedger(root, into)) return LEDGER_TEMPLATE;
  const schema = changeSchema(path.dirname(path.resolve(root, into)));
  return readIf(path.join(root, 'openspec/schemas', schema, 'templates', path.basename(into)), []);
}

// `expect` (wave.mjs): the sha256 the artifact must have when it is read, or
// null when it must not exist yet, so a write by someone else since the guard
// was checked is never merged in as if it were the checkers'. The result's
// `sha256` is that of the bytes written.
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
function readExpected(target, expect, problems) {
  let buffer = null;
  try { buffer = fs.readFileSync(target); } catch { /* missing */ }
  if ((buffer === null ? null : sha256(buffer)) !== expect) return { stale: true };
  if (buffer === null) return { text: null };
  if ((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff) || buffer.includes(0)) {
    problems.push(`${path.basename(target)} is not UTF-8 (it looks like UTF-16); save it again as UTF-8`);
    return { text: '' };
  }
  return { text: buffer.toString('utf8').replace(/^\uFEFF/, '') };
}

export function merge(root, { into, parts, clean = false, expect }) {
  let problems = checkPaths(root, into, parts);
  if (problems.length) return { ok: false, problems };

  const target = path.resolve(root, into);
  let existing;
  if (expect !== undefined) {
    const read = readExpected(target, expect, problems);
    if (read.stale) return { ok: false, problems: [`${into} changed since the guard was checked (someone else wrote it); nothing merged: run wave.mjs check`] };
    existing = read.text;
  } else existing = readIf(target, problems);
  const base = existing ?? templateFor(root, into) ?? '';
  const eol = /\r\n/.test(base) ? '\r\n' : '\n';
  const lines = base.split(/\r?\n/);
  let table = tables(lines)[0] ?? null;

  const files = parts.flatMap((entry) => partFiles(root, entry, problems));
  if (files.length === 0 && problems.length === 0) problems.push('no part files to merge');
  const show = (f) => path.relative(root, f).split(path.sep).join('/');
  const incoming = [];
  for (const file of files) {
    const before = problems.length;
    const text = readIf(file, problems);
    if (problems.length > before) continue;
    const found = tables((text ?? '').split(/\r?\n/));
    if (found.length === 0) { problems.push(`${show(file)} has no Markdown table`); continue; }
    for (const part of found) {
      if (!table) table = { start: lines.length, end: lines.length, header: part.header, separator: part.separator, names: part.names, rows: [] };
      if (part.names.join('|') !== table.names.join('|')) { problems.push(`${show(file)}: table header ${part.header} differs from ${table.header}`); continue; }
      for (const raw of part.rows) {
        if (isPlaceholder(raw)) continue;
        const { row, ok } = fitted(raw, table.names.length);
        if (!ok) { problems.push(`${show(file)}: row has ${cellsOf(raw).length} cells, the table has ${table.names.length}: ${raw}`); continue; }
        incoming.push({ row, file });
      }
    }
  }
  if (problems.length) return { ok: false, problems };

  const ledger = isLedger(root, into);
  if (ledger && !LEDGER_HEADER.test(table.names[0] ?? '')) return { ok: false, problems: [`${LEDGER} must hold the table | Pair | Topic | Verdict | Evidence |, not ${table.header}`] };
  // The consistency ledger: a row is the link of two capabilities on one topic,
  // judged on the specs as they were when the checker got them. The checker
  // copies the pair code consistency.mjs items gives (<!-- pair <a> <b> -->);
  // a code that is no longer either spec's means a spec changed since (refused).
  if (ledger) {
    for (const item of incoming) {
      const cells = cellsOf(item.row);
      const key = pairKey(cells[0] ?? '');
      if (!key) { problems.push(`${show(item.file)}: the Pair cell must name two capabilities as "a <-> b": ${item.row}`); continue; }
      const given = (cells[2] ?? '').match(PAIR_STAMP);
      const [a, b] = key.split(' <-> ');
      if (!TOPIC.test(topicKey(cells[1] ?? ''))) { problems.push(`${show(item.file)}: the topic of ${a} <-> ${b} must be one consistency.mjs items gives (uses, data <object>, file <path>): ${visible(cells[1] ?? '')}`); continue; }
      const verdict = parseVerdict(cells[2] ?? '').kind;
      if (verdict === 'question' || verdict === 'accepted') { problems.push(`${show(item.file)}: a checker writes no "${verdict}" verdict (${a} <-> ${b}, ${visible(cells[1] ?? '')}); only the orchestrator writes it, in ${LEDGER} itself`); continue; }
      if (verdict === 'invalid' || verdict === 'blank') { problems.push(`${show(item.file)}: the verdict of ${a} <-> ${b} (${visible(cells[1] ?? '')}) must be consistent, conflict, duplicate, term or unclear: ${visible(cells[2] ?? '')}`); continue; }
      if (!given) { problems.push(`${show(item.file)}: the row for ${a} <-> ${b} (${visible(cells[1] ?? '')}) has no pair code; copy the code consistency.mjs items gives into the Verdict cell after the verdict`); continue; }
      const [ca, cb] = validCodes(root, key);
      // The code is written in the order of the sorted pair; a pair written b <-> a keeps it.
      const codes = [given[1].toLowerCase(), given[2].toLowerCase()];
      if (!ca.has(codes[0]) || !cb.has(codes[1])) { problems.push(`${show(item.file)}: the checker compared ${a} <-> ${b} (${visible(cells[1] ?? '')}) when ${!ca.has(codes[0]) && !cb.has(codes[1]) ? 'both specs were' : `the spec of ${!ca.has(codes[0]) ? a : b} was`} different from now; have a checker compare the pair again`); continue; }
      cells[0] = `${a} <-> ${b}`;
      cells[2] = `${cells[2].replace(new RegExp(PAIR_STAMP.source, 'gi'), '').trim()} <!-- pair ${codes[0]} ${codes[1]} -->`;
      item.row = `| ${cells.join(' | ')} |`;
      // The person's decision on the same specs stays: a check again replaces it
      // only after a spec changed (or after the orchestrator deleted the row).
      const old = ledgerRows([table.header, table.separator, ...table.rows].join('\n')).get(`${key}|${topicKey(cells[1] ?? '')}`);
      if (old && (old.parsed.kind === 'question' || old.parsed.kind === 'accepted') && old.stamp && old.stamp[0] === codes[0] && old.stamp[1] === codes[1]) {
        problems.push(`${show(item.file)}: ${LEDGER} holds "${old.verdict}" for ${a} <-> ${b} (${visible(cells[1] ?? '')}) on the same specs; the person's decision stays. Delete that row first to have the pair judged again`);
      }
    }
    if (problems.length) return { ok: false, problems };
  }
  const byId = !ledger && (table.names[0] === 'item' || (path.basename(into).toLowerCase() === 'crosscheck.md' && !/^(path|パス)$/.test(table.names[0])));
  // A walkthrough lists several behaviors per entry point: rows are grouped by
  // the entry point; the rows of this merge replace the group (see writeGrouped).
  if (WALK_HEADER.test(table.names[0] ?? '')) return writeGrouped(root, { into, target, lines, table, incoming, files, parts, clean, eol });
  // The survey's crosscheck judges inventory rows as they were given to the
  // checker: draft.mjs items gives each path its row code, the checker copies it
  // into its row, and a code that no longer matches means the row changed since
  // (the part is refused). A row without a code gets the code of the row as it
  // is now, so gate.mjs still sees a row that changes later.
  if (!byId && changeSchema(path.dirname(target)) === 'spec-relay-survey' && path.basename(into).toLowerCase() === 'crosscheck.md') {
    const inventory = new Map(inventoryRows(readIf(path.join(path.dirname(target), 'inventory.md'), []) ?? '').map((r) => [r.path.toLowerCase(), r]));
    for (const item of incoming) {
      const cells = cellsOf(item.row);
      const row = inventory.get(rowKey(item.row, false).key);
      if (!row || cells.length < 2) continue;
      const code = surveyRowStamp(row);
      const given = item.row.match(ROW_STAMP)?.[1]?.toLowerCase();
      if (given && given !== code) { problems.push(`${show(item.file)}: the checker judged ${row.path} as the inventory row was before it changed (row ${given}, now ${code}); have a checker judge the row again`); continue; }
      cells.forEach((c, i) => { cells[i] = c.replace(new RegExp(ROW_STAMP.source, 'gi'), '').trim(); });
      cells[1] = `${cells[1]} <!-- row ${code} -->`;
      item.row = `| ${cells.join(' | ')} |`;
    }
    if (problems.length) return { ok: false, problems };
  }
  // An extract's or an amendment's crosscheck judges each requirement and screen
  // as its text was: the row gets the code of that text (`<!-- item <code> -->`
  // in the Item cell; draft.mjs items gives it, and the checker may copy it),
  // so gate.mjs refuses the row once the text changes. A copied code that no
  // longer matches means the text changed while the checker read it (refused).
  const itemStamped = byId && ['spec-relay-extract', 'spec-relay-amend'].includes(changeSchema(path.dirname(target))) && path.basename(into).toLowerCase() === 'crosscheck.md';
  if (itemStamped) {
    const codes = itemCodes(path.dirname(target));
    for (const item of incoming) {
      const cells = cellsOf(item.row);
      const key = itemKey(cells[0]);
      const code = key && codes.get(key);
      const given = (cells[0] ?? '').match(ITEM_STAMP)?.[1]?.toLowerCase();
      if (!code) continue;
      if (given && given !== code) { problems.push(`${show(item.file)}: the checker read ${plain(visible(cells[0]))} as it was before it changed (item ${given}, now ${code}); have a checker check it again`); continue; }
      cells[0] = `${cells[0].replace(new RegExp(ITEM_STAMP.source, 'gi'), '').trim()} <!-- item ${code} -->`;
      item.row = `| ${cells.join(' | ')} |`;
    }
    if (problems.length) return { ok: false, problems };
  }
  const rows = new Map();
  const claim = (row, where) => {
    const { key, name } = ledger ? { key: `${pairKey(cellsOf(row)[0] ?? '')}|${topicKey(cellsOf(row)[1] ?? '')}`, name: null } : rowKey(row, byId);
    if (!key) { problems.push(`${where}: row has an empty first cell: ${row}`); return null; }
    const old = rows.get(key);
    if (old && name && old.name && old.name !== name) {
      problems.push(`${where}: ${key} names "${plain(visible(cellsOf(row)[0]))}", but ${old.where} names it "${plain(visible(cellsOf(old.row)[0]))}"; renumber the items or fix the name; if the name was changed on purpose, delete the old row from ${old.where === path.basename(into) ? into : old.where} and merge again`);
      return null;
    }
    return { key, name, old };
  };
  for (const row of table.rows) {
    if (isPlaceholder(row)) continue;
    const c = claim(row, path.basename(into));
    if (c) rows.set(c.key, { row, name: c.name, where: path.basename(into) });
  }
  let added = 0, replaced = 0;
  for (const { row, file } of incoming) {
    const c = claim(row, show(file));
    if (!c) continue;
    if (c.old) replaced += 1; else added += 1;
    rows.set(c.key, { row, name: c.name, where: show(file) });
  }
  if (problems.length) return { ok: false, problems };

  const sorted = [...rows.keys()].sort(compareKeys).map((key) => rows.get(key).row);
  const head = lines.slice(0, table.start);
  if (table.start === lines.length) {
    while (head.length && head.at(-1).trim() === '') head.pop();
    if (head.length) head.push('');
  }
  // A port's crosscheck is about the code as it is now: stamp it with the target
  // hash, so gate.mjs port-done fails when the code changes after the check.
  const stamped = changeSchema(path.dirname(target)) === 'spec-relay-port' && path.basename(into).toLowerCase() === 'crosscheck.md';
  const kept = (list) => (stamped ? list.filter((line) => !CODE_STAMP.test(line)) : list);
  const stamp = stamped ? [`<!-- spec-relay: code checked sha256:${targetHash(root)} -->`, ''] : [];
  const top = kept(head);
  const at = top.findIndex((line) => /^#\s/.test(line));
  const rest = top.slice(at + 1);
  while (rest.length && rest[0].trim() === '') rest.shift();
  const before = !stamped ? top : at >= 0 ? [...top.slice(0, at + 1), '', ...stamp, ...rest] : [...stamp, ...rest];
  const out = [...before, table.header, table.separator, ...sorted, ...kept(lines.slice(table.end))];
  let text = out.join(eol);
  if (!text.endsWith(eol)) text += eol;
  try {
    fs.writeFileSync(target, text, 'utf8');
  } catch (e) {
    return { ok: false, problems: [`could not write ${into}: ${e.message}`] };
  }

  if (clean) cleanParts(root, files, parts);
  problems = [];
  return { ok: true, into: show(target), rows: sorted.length, added, replaced, parts: files.map(show), ...(clean ? { cleaned: true } : {}), sha256: sha256(Buffer.from(text, 'utf8')), problems };
}

function writeGrouped(root, { into, target, lines, table, incoming, files, parts, clean, eol }) {
  const show = (f) => path.relative(root, f).split(path.sep).join('/');
  const groups = new Map();
  for (const row of table.rows) {
    if (isPlaceholder(row)) continue;
    const { key } = rowKey(row, false);
    if (!key) return { ok: false, problems: [`${path.basename(into)}: row has an empty first cell: ${row}`] };
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  let added = 0; let replaced = 0;
  // Two checkers of one wave may both walk an entry point (a shared handler):
  // their rows add up. A walk again after a fix is merged on its own and replaces.
  const fresh = new Map();
  for (const { row, file } of incoming) {
    const { key } = rowKey(row, false);
    if (!key) return { ok: false, problems: [`${show(file)}: row has an empty first cell: ${row}`] };
    if (!fresh.has(key)) fresh.set(key, []);
    if (!fresh.get(key).includes(row)) fresh.get(key).push(row);
  }
  // A gap or a vague row that a walk again leaves out must have been fixed in the
  // spec: the orchestrator confirms each one instead of letting it vanish.
  const dropped = [];
  for (const [key, rows] of fresh) {
    if (groups.has(key)) {
      replaced += 1;
      for (const old of groups.get(key)) {
        const cells = cellsOf(old);
        const kind = parseWalkVerdict(cells[2] ?? '').kind;
        if ((kind === 'gap' || kind === 'vague') && !rows.includes(old)) dropped.push(`${visible(cells[0])} | ${visible(cells[1] ?? '')} | ${visible(cells[2] ?? '')}`);
      }
    } else added += 1;
    groups.set(key, rows);
  }
  const sorted = [...groups.keys()].sort(compareKeys).flatMap((key) => groups.get(key));
  const head = lines.slice(0, table.start);
  if (table.start === lines.length) {
    while (head.length && head.at(-1).trim() === '') head.pop();
    if (head.length) head.push('');
  }
  let text = [...head, table.header, table.separator, ...sorted, ...lines.slice(table.end)].join(eol);
  if (!text.endsWith(eol)) text += eol;
  try { fs.writeFileSync(target, text, 'utf8'); } catch (e) { return { ok: false, problems: [`could not write ${into}: ${e.message}`] }; }
  if (clean) cleanParts(root, files, parts);
  return { ok: true, into: show(target), rows: sorted.length, entries: groups.size, added, replaced, ...(dropped.length ? { dropped, note: 'these gap or vague rows are gone after the walk again: confirm the spec now states each behavior' } : {}), parts: files.map(show), ...(clean ? { cleaned: true } : {}), sha256: sha256(Buffer.from(text, 'utf8')), problems: [] };
}

function cleanParts(root, files, parts) {
  for (const file of files) fs.rmSync(file, { force: true });
  for (const entry of parts) {
    const dir = path.resolve(root, entry);
    try { if (fs.statSync(dir).isDirectory() && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir); } catch { /* already gone */ }
  }
}

export function main(argv) {
  const opts = { root: process.cwd(), parts: [], clean: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--clean') { opts.clean = true; continue; }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) return usage();
    if (arg === '--into') opts.into = value;
    else if (arg === '--parts') opts.parts.push(value);
    else if (arg === '--root') opts.root = value;
    else return usage();
    i += 1;
  }
  if (!opts.into || opts.parts.length === 0) return usage();
  if (!fs.existsSync(path.join(opts.root, 'openspec'))) {
    console.error(`merge: no openspec/ folder in ${path.resolve(opts.root)}. Run this from the repository root or pass --root DIR.`);
    return 2;
  }
  // While a wave is open, a folder may hold a part another task is still
  // writing: wave.mjs merge takes the returned tasks' part files, end the folders.
  const open = openWaves(opts.root);
  const folder = opts.parts.find((p) => { try { return fs.statSync(path.resolve(opts.root, p)).isDirectory(); } catch { return false; } });
  if (open.length && folder) {
    console.log(JSON.stringify({ ok: false, problems: [`wave ${open.join(', ')} is open and ${folder} is a folder: merge with wave.mjs merge ${open[0]} --into ${opts.into} --parts <part file> for the tasks that returned, or with wave.mjs end ${open[0]} --into ${opts.into} --parts ${folder} once every task has returned`] }, null, 2));
    return 1;
  }
  const result = merge(opts.root, opts);
  console.log(JSON.stringify(result, null, 2));
  return result.ok ? 0 : 1;
}

function usage() {
  console.error('Usage: node merge.mjs --into openspec/changes/CHANGE/FILE.md --parts openspec/spec-relay/work/... [--parts ...] [--clean] [--root DIR]');
  return 2;
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (invokedDirectly()) process.exitCode = main(process.argv.slice(2));
