// The tables and columns of two database definitions, compared by name: the
// old system's DDL against the new system's, for the rule in design.md that
// the new system keeps the old table names, column names and column counts.
//
// It reads SQL text only (CREATE TABLE, ALTER TABLE ... ADD/DROP/RENAME
// COLUMN, RENAME TO, DROP TABLE, in file order, the files in name order so
// that V1__, V2__ migrations apply in turn), from MySQL, PostgreSQL, SQL
// Server, Oracle and SQLite (sp_rename in SQL Server is not read: write the
// renamed table or column in design.md). Names compare without quotes, brackets, schema
// and case. Types are not compared: the same meaning has other names in
// another database.
import fs from 'node:fs';
import path from 'node:path';

const unquote = (name) => String(name ?? '').trim().replace(/^[`"[]|[`"\]]$/g, '');
// The last part of schema.table, without quotes: the name as both sides know it.
export const bareName = (name) => {
  const parts = String(name ?? '').trim().match(/(?:`[^`]*`|"[^"]*"|\[[^\]]*\]|[^.\s])+/g) ?? [''];
  return unquote(parts[parts.length - 1]).toLowerCase();
};
const NAME = String.raw`(?:` + '`[^`]+`' + String.raw`|"[^"]+"|\[[^\]]+\]|[\w$#]+)(?:\s*\.\s*(?:` + '`[^`]+`' + String.raw`|"[^"]+"|\[[^\]]+\]|[\w$#]+))*`;

// The text without comments and string contents (a ';' or '(' inside a default value stays harmless).
function clean(sql) {
  let out = '';
  for (let i = 0; i < sql.length;) {
    const c = sql[i]; const d = sql[i + 1];
    if (c === '-' && d === '-') { const j = sql.indexOf('\n', i); i = j < 0 ? sql.length : j; continue; }
    if (c === '#' && (i === 0 || sql[i - 1] === '\n')) { const j = sql.indexOf('\n', i); i = j < 0 ? sql.length : j; continue; }
    if (c === '/' && d === '*') { const j = sql.indexOf('*/', i + 2); i = j < 0 ? sql.length : j + 2; continue; }
    if (c === "'") { let j = i + 1; while (j < sql.length && !(sql[j] === "'" && sql[j + 1] !== "'")) j += sql[j] === "'" ? 2 : 1; out += "''"; i = j + 1; continue; }
    out += c; i += 1;
  }
  return out;
}

// The parts of a column list, split at the commas outside parentheses.
function topLevel(body) {
  const parts = []; let depth = 0; let cur = '';
  for (const ch of body) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

const columnName = (def) => bareName(def.match(/^(`[^`]+`|"[^"]+"|\[[^\]]+\]|[^\s(]+)/)?.[1] ?? '');
const CONSTRAINT = /^(?:CONSTRAINT|PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE(?:\s+(?:KEY|INDEX))?\s*[(`"[\w]|UNIQUE\s*\(|KEY|INDEX|FULLTEXT|SPATIAL|CHECK|EXCLUDE|PERIOD\s+FOR)\b/i;

// The tables of SQL text: Map(name -> { name, columns: [names] }), applied in order.
export function parseDdl(sql, tables = new Map()) {
  const text = clean(String(sql ?? '').replace(/^\uFEFF/, ''));
  for (const raw of text.split(/;|^\s*GO\s*$/im)) {
    const st = raw.trim();
    if (!st) continue;
    let m = st.match(new RegExp(String.raw`^CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:GLOBAL\s+|LOCAL\s+)?(?:TEMPORARY|TEMP)\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${NAME})\s*\(`, 'i'));
    if (m) {
      const open = st.indexOf('(', m.index + m[0].length - 1);
      let depth = 0; let end = -1;
      for (let i = open; i < st.length; i += 1) { if (st[i] === '(') depth += 1; if (st[i] === ')') { depth -= 1; if (depth === 0) { end = i; break; } } }
      const body = st.slice(open + 1, end < 0 ? st.length : end);
      const columns = topLevel(body).filter((p) => !CONSTRAINT.test(p)).map(columnName);
      tables.set(bareName(m[1]), { name: unquote(m[1].split('.').pop()), columns: columns.filter(Boolean) });
      continue;
    }
    m = st.match(new RegExp(String.raw`^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(${NAME}(?:\s*,\s*${NAME})*)`, 'i'));
    if (m) { for (const t of m[1].split(',')) tables.delete(bareName(t)); continue; }
    m = st.match(new RegExp(String.raw`^(?:ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${NAME})\s+RENAME\s+TO\s+(${NAME})|RENAME\s+TABLE\s+(${NAME})\s+TO\s+(${NAME}))`, 'i'));
    if (m && (m[1] || m[3])) {
      const from = bareName(m[1] ?? m[3]); const to = m[2] ?? m[4];
      const t = tables.get(from);
      if (t) { tables.delete(from); tables.set(bareName(to), { ...t, name: unquote(to.split('.').pop()) }); }
      continue;
    }
    m = st.match(new RegExp(String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${NAME})\s+([\s\S]+)$`, 'i'));
    if (m) {
      const t = tables.get(bareName(m[1]));
      if (!t) continue;
      for (const action of topLevel(m[2])) {
        let a = action.match(new RegExp(String.raw`^RENAME\s+(?:COLUMN\s+)?(${NAME})\s+TO\s+(${NAME})`, 'i'));
        if (a) { t.columns = t.columns.map((c) => (c === bareName(a[1]) ? bareName(a[2]) : c)); continue; }
        a = action.match(new RegExp(String.raw`^DROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?(${NAME})`, 'i'));
        if (a && !/^DROP\s+(?:CONSTRAINT|PRIMARY|FOREIGN|INDEX|KEY|CHECK|DEFAULT)\b/i.test(action)) { t.columns = t.columns.filter((c) => c !== bareName(a[1])); continue; }
        a = action.match(/^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([\s\S]+)$/i);
        if (a && !CONSTRAINT.test(a[1].trim())) {
          const inner = a[1].trim().replace(/^\(([\s\S]*)\)$/, '$1');
          for (const def of topLevel(inner)) if (!CONSTRAINT.test(def)) { const c = columnName(def); if (c && !t.columns.includes(c)) t.columns.push(c); }
        }
      }
    }
  }
  return tables;
}

// The .sql files of a file or folder (folders recursively), in name order.
export function sqlFiles(where) {
  const st = fs.statSync(where);
  if (st.isFile()) return [where];
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(sql|ddl)$/i.test(e.name)) out.push(p); } };
  walk(where);
  return out;
}

export function readDdl(paths) {
  const tables = new Map();
  for (const p of paths) for (const f of sqlFiles(p)) parseDdl(fs.readFileSync(f, 'utf8'), tables);
  return tables;
}

// The exceptions design.md allows, from its table under 「## データベース」:
// every name in `code` in the first column may be gone or changed, every name
// in the second column may be new. table.column names one column.
export function allowedChanges(designText) {
  const lines = String(designText ?? '').replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((l) => /^#{1,6}\s.*データベース/.test(l));
  const gone = new Set(); const added = new Set();
  if (start < 0) return { gone, added };
  let header = true;
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(l)) break;
    if (!/^\s*\|/.test(l)) continue;
    if (/^\s*\|[\s:|-]+\|\s*$/.test(l)) continue;
    const cells = l.trim().replace(/^\||\|$/g, '').split('|');
    if (header) { header = false; continue; }
    if (cells.some((c) => /^\s*[（(]例[)）]/.test(c))) continue;
    const names = (cell) => [...String(cell ?? '').matchAll(/`([^`]+)`/g)].map((m) => m[1].trim().toLowerCase().replace(/["`[\]]/g, ''));
    for (const n of names(cells[0])) gone.add(n);
    for (const n of names(cells[1])) added.add(n);
  }
  return { gone, added };
}

// What differs by name: { problems: [lines], allowed: [lines], tables: { old, new } }.
export function compareDdl(oldTables, newTables, allowed = { gone: new Set(), added: new Set() }) {
  const problems = []; const ok = [];
  const say = (allowedHere, line) => (allowedHere ? ok : problems).push(line);
  for (const [key, t] of oldTables) {
    const n = newTables.get(key);
    if (!n) { say(allowed.gone.has(key), `table ${t.name}: not in the new schema`); continue; }
    for (const c of t.columns) if (!n.columns.includes(c)) say(allowed.gone.has(`${key}.${c}`) || allowed.gone.has(c), `${t.name}.${c}: not in the new schema`);
    for (const c of n.columns) if (!t.columns.includes(c)) say(allowed.added.has(`${key}.${c}`) || allowed.added.has(c), `${t.name}.${c}: only in the new schema`);
    if (t.columns.length !== n.columns.length) {
      const explained = t.columns.filter((c) => !n.columns.includes(c)).every((c) => allowed.gone.has(`${key}.${c}`) || allowed.gone.has(c))
        && n.columns.filter((c) => !t.columns.includes(c)).every((c) => allowed.added.has(`${key}.${c}`) || allowed.added.has(c));
      say(explained, `${t.name}: ${t.columns.length} column(s) on the old system, ${n.columns.length} on the new`);
    }
  }
  for (const [key, n] of newTables) if (!oldTables.has(key)) say(allowed.added.has(key), `table ${n.name}: only in the new schema`);
  return { problems, allowed: ok };
}
