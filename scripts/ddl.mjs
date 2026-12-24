// The tables and columns of two database definitions, compared by name: the
// old system's DDL against the new system's, for the rule in design.md that
// the new system keeps the old table names, column names and column counts.
//
// It reads SQL text only (CREATE TABLE, ALTER TABLE ... ADD/DROP/RENAME/
// CHANGE COLUMN, RENAME TO, DROP TABLE, in file order, the files in name order
// so that V1__, V2__ migrations apply in turn), from MySQL, PostgreSQL, SQL
// Server, Oracle and SQLite, in UTF-8, UTF-16 (what SQL Server Management
// Studio writes) or Shift_JIS. Names compare without quotes, brackets, schema
// and case, Japanese names included; the same name in two schemas is two tables. Types are not compared: the same meaning
// has other names in another database. What it cannot read (CREATE TABLE ...
// AS SELECT, LIKE, sp_rename) it names in its warnings, so that a person
// writes those tables in design.md instead of trusting a silent pass.
import fs from 'node:fs';
import path from 'node:path';

const unquote = (name) => {
  const t = String(name ?? '').trim();
  if (/^\[.*\]$/s.test(t)) return t.slice(1, -1).replace(/\]\]/g, ']');
  if (/^".*"$/s.test(t)) return t.slice(1, -1).replace(/""/g, '"');
  if (/^`.*`$/s.test(t)) return t.slice(1, -1).replace(/``/g, '`');
  return t;
};
// One identifier: quoted (`a`, "a", [a]) or bare, Japanese letters included.
// biome-ignore lint/style/useTemplate: the pattern itself contains backticks
// biome-ignore lint/complexity/noUselessStringRaw: String.raw keeps the escapes readable
const PART = String.raw`(?:` + '`(?:[^`]|``)+`' + String.raw`|"(?:[^"]|"")+"|\[(?:[^\]]|\]\])+\]|[\p{L}\p{N}_$#@]+)`;
const NAME = String.raw`${PART}(?:\s*\.\s*${PART})*`;
const parts = (name) => String(name ?? '').trim().match(new RegExp(PART, 'gu')) ?? [''];
// The last part of schema.table, without quotes: the name as both sides know it.
export const bareName = (name) => { const p = parts(name); return unquote(p[p.length - 1]).toLowerCase(); };
// Its schema (sales of sales.orders). The default one is '': orders, dbo.orders
// (SQL Server) and public.orders (PostgreSQL) are the same table.
const DEFAULT_SCHEMA = new Set(['dbo', 'public']);
const schemaName = (name) => {
  const p = parts(name); const s = p.length > 1 ? unquote(p[p.length - 2]).toLowerCase() : '';
  return DEFAULT_SCHEMA.has(s) ? '' : s;
};
const re = (source) => new RegExp(source, 'iu');

// The text without comments and string contents (a ';' or '(' inside a
// default value stays harmless). MySQL also escapes a quote with a backslash;
// elsewhere a backslash is a plain letter ('C:\\data\\').
function clean(sql) {
  const mysql = /`|\bENGINE\s*=|\bAUTO_INCREMENT\b/i.test(sql);
  let out = '';
  for (let i = 0; i < sql.length;) {
    const c = sql[i]; const d = sql[i + 1];
    if (c === '-' && d === '-') { const j = sql.indexOf('\n', i); i = j < 0 ? sql.length : j; continue; }
    if (c === '#' && mysql) { const j = sql.indexOf('\n', i); i = j < 0 ? sql.length : j; continue; }
    if (c === '/' && d === '*') { const j = sql.indexOf('*/', i + 2); i = j < 0 ? sql.length : j + 2; continue; }
    if (c === "'") {
      let j = i + 1;
      for (; j < sql.length; j += 1) {
        if (mysql && sql[j] === '\\') { j += 1; continue; }
        if (sql[j] === "'") { if (sql[j + 1] === "'") { j += 1; continue; } break; }
      }
      out += "''"; i = j + 1; continue;
    }
    out += c; i += 1;
  }
  return out;
}

// A statement that starts a new object (never a column that happens to be called "drop").
const OBJECT = String.raw`(?:CREATE|ALTER|DROP)\s+(?:[A-Za-z]+\s+){0,3}(?:TABLE|INDEX|VIEW|SEQUENCE|PROCEDURE|PROC|FUNCTION|TRIGGER|SCHEMA|DATABASE|TYPE)\b`;
// The statements: split at ';', at a GO or a lone '/' line (SQL Server,
// SQL*Plus), and before CREATE, ALTER and DROP at the start of a line (a
// script without separators; a CREATE inside IF ... BEGIN ... END).
function statements(text) {
  return text
    .replace(/^\s*(?:GO|\/)\s*$/gim, ';')
    .replace(/\bBEGIN\s+(?=(?:CREATE|ALTER|DROP)\s)/gi, ';')
    .replace(new RegExp(`^(?=[ \\t]*${OBJECT})`, 'gim'), ';')
    .split(';')
    .map((st) => st.trim().replace(/^BEGIN\s+/i, '').replace(/\s+END$/i, ''))
    .filter(Boolean);
}

// Decodes a definition file: UTF-8, UTF-16 with or without a BOM, or Shift_JIS.
export function decodeSql(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  const head = bytes.subarray(0, 4000);
  const zeros = head.filter((b) => b === 0).length;
  if (head.length && zeros > head.length / 4) return new TextDecoder(head[0] === 0 ? 'utf-16be' : 'utf-16le').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { /* not UTF-8 */ }
  try { return new TextDecoder('shift_jis').decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); }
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

const columnName = (def) => bareName(def.match(new RegExp(`^${PART}`, 'u'))?.[0] ?? '');
const CONSTRAINT = /^(?:CONSTRAINT|PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE(?:\s+(?:KEY|INDEX))?\s*[(`"[\w]|UNIQUE\s*\(|FULLTEXT|SPATIAL|CHECK|EXCLUDE|PERIOD\s+FOR)\b/i;

// KEY and INDEX start a constraint only with an index's list of columns after
// them (KEY idx (a), INDEX ix NONCLUSTERED (a)): `key varchar(20)` is a column.
const INDEX_WORDS = String.raw`(?:\s+(?:UNIQUE|CLUSTERED|NONCLUSTERED|COLUMNSTORE|USING\s+\w+))*`;
const INDEX_LIST = new RegExp(String.raw`^(?:KEY|INDEX)\b(?:\s*${PART})?${INDEX_WORDS}\s*\(\s*(?!\d|'|max\b)`, 'iu');
// SQL Server's INDEX cci CLUSTERED COLUMNSTORE has no list, and HASH stands before one.
const INDEX_KIND = new RegExp(String.raw`^INDEX\s+${PART}\s+(?:UNIQUE\s+)?(?:CLUSTERED|NONCLUSTERED|HASH)\b`, 'iu');
const isConstraint = (def) => (/^(?:KEY|INDEX)\b/i.test(def) ? INDEX_LIST.test(def) || INDEX_KIND.test(def) : CONSTRAINT.test(def));

// The key of the table a DROP, ALTER or RENAME means, or undefined. Without one
// in its schema, a statement that names no schema means the only table there is,
// and one that names a schema the table written without (USE shop; CREATE TABLE
// orders; ALTER TABLE shop.orders). A DROP does not go that far: a table gone by
// mistake would hide a difference. What it leaves out it names in `warnings`.
function keyOf(tables, name, warnings, { drop = false } = {}) {
  const bare = bareName(name); const schema = schemaName(name); const named = parts(name).length > 1;
  const same = [...tables].filter(([, t]) => t.bare === bare);
  const found = same.find(([, t]) => t.schema === schema)
    ?? (named ? (drop ? undefined : same.find(([, t]) => !t.named)) : same.length === 1 ? same[0] : undefined);
  if (!found && same.length && !(drop && named && same.every(([, t]) => t.named))) warnings.push(`${drop ? 'DROP' : 'ALTER'} TABLE ${name.trim()} not applied: ${same.length === 1 ? 'the table of that name stands in another schema or in none' : 'several schemas have a table of that name'}; write the schema there, or the change in design.md`);
  return found?.[0];
}
// Puts a table in. The same name in two schemas is two tables: the second has
// its schema in its key.
function putTable(tables, name, columns) {
  const bare = bareName(name); const schema = schemaName(name);
  const there = [...tables].filter(([, x]) => x.bare === bare);
  const same = there.find(([, x]) => x.schema === schema);
  tables.set(same ? same[0] : there.length ? `${schema || 'dbo'}.${bare}` : bare, { name: unquote(parts(name).pop()), bare, schema, named: parts(name).length > 1, columns });
}

// The tables of SQL text: Map(name -> { name, bare, schema, columns: [names] }),
// applied in order; what could not be read goes in `warnings`.
export function parseDdl(sql, tables = new Map(), warnings = []) {
  const text = clean(String(sql ?? '').replace(/^\uFEFF/, ''));
  for (const st of statements(text)) {
    let m = st.match(re(String.raw`^CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:GLOBAL\s+|LOCAL\s+|PRIVATE\s+)?(?:TEMPORARY|TEMP)\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${NAME})\s*(\(|\S)`));
    if (m && m[2] === '(') {
      const open = m.index + m[0].length - 1;
      let depth = 0; let end = -1;
      for (let i = open; i < st.length; i += 1) { if (st[i] === '(') depth += 1; if (st[i] === ')') { depth -= 1; if (depth === 0) { end = i; break; } } }
      const defs = topLevel(st.slice(open + 1, end < 0 ? st.length : end));
      if (defs.some((d) => /^LIKE\s/i.test(d))) { warnings.push(`CREATE TABLE ${unquote(parts(m[1]).pop())} (LIKE ...) not read: write its columns in design.md`); continue; }
      const columns = defs.filter((d) => !isConstraint(d)).map(columnName).filter(Boolean);
      putTable(tables, m[1], columns);
      continue;
    }
    if (m) { warnings.push(`CREATE TABLE ${unquote(parts(m[1]).pop())} without a column list (AS SELECT, LIKE, PARTITION OF) not read: write its columns in design.md`); continue; }
    m = st.match(re(String.raw`^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(${NAME}(?:\s*,\s*${NAME})*)`));
    if (m) { for (const t of m[1].split(/\s*,\s*/)) tables.delete(keyOf(tables, t, warnings, { drop: true })); continue; }
    m = st.match(re(String.raw`^(?:ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${NAME})\s+RENAME\s+TO\s+(${NAME})|RENAME\s+TABLE\s+(${NAME})\s+TO\s+(${NAME}))`));
    if (m) {
      const from = keyOf(tables, m[1] ?? m[3], warnings); const to = m[2] ?? m[4];
      const t = tables.get(from);
      if (t) { tables.delete(from); putTable(tables, schemaName(to) || !t.schema ? to : `"${t.schema}".${to}`, t.columns); }
      continue;
    }
    if (/^EXEC(?:UTE)?\s+sp_rename\b/i.test(st)) { warnings.push('sp_rename not read: write the renamed table or column in design.md'); continue; }
    m = st.match(re(String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${NAME})\s+([\s\S]+)$`));
    if (m) {
      const t = tables.get(keyOf(tables, m[1], warnings));
      if (!t) continue;
      // T-SQL lists several columns after one ADD or DROP COLUMN: "DROP COLUMN a, b".
      let last = null;
      for (const action of topLevel(m[2])) {
        let a = action.match(re(String.raw`^RENAME\s+(?:COLUMN\s+)?(${NAME})\s+TO\s+(${NAME})`));
        if (a) { t.columns = t.columns.map((c) => (c === bareName(a[1]) ? bareName(a[2]) : c)); last = null; continue; }
        a = action.match(re(String.raw`^CHANGE\s+(?:COLUMN\s+)?(${PART})\s+(${PART})`));
        if (a) { t.columns = t.columns.map((c) => (c === bareName(a[1]) ? bareName(a[2]) : c)); last = null; continue; }
        if (/^DROP\s+(?:CONSTRAINT|PRIMARY|FOREIGN|INDEX|KEY|CHECK|DEFAULT|PERIOD)\b/i.test(action)) { last = null; continue; }
        a = action.match(re(String.raw`^DROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?(${NAME})`));
        if (a) { t.columns = t.columns.filter((c) => c !== bareName(a[1])); last = 'drop'; continue; }
        a = action.match(/^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([\s\S]+)$/i);
        if (a) {
          last = null;
          if (isConstraint(a[1].trim())) continue;
          const inner = a[1].trim().replace(/^\(([\s\S]*)\)$/, '$1');
          for (const def of topLevel(inner)) if (!isConstraint(def)) { const c = columnName(def); if (c && !t.columns.includes(c)) t.columns.push(c); }
          last = 'add';
          continue;
        }
        if (/^(?:ALTER|MODIFY)\b/i.test(action)) { last = null; continue; }
        if (last === 'drop') { const c = columnName(action); t.columns = t.columns.filter((x) => x !== c); continue; }
        if (last === 'add' && !isConstraint(action)) { const c = columnName(action); if (c && !t.columns.includes(c)) t.columns.push(c); }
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

// Every table of the files: { tables, warnings }.
export function readDdl(paths) {
  const tables = new Map();
  const warnings = [];
  for (const p of paths) {
    for (const f of sqlFiles(p)) {
      const text = decodeSql(fs.readFileSync(f));
      const said = (text.match(/\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:\w+\s+)?TABLE\b/gi) ?? []).length;
      const before = tables.size;
      const mine = [];
      parseDdl(text, tables, mine);
      warnings.push(...mine.map((w) => `${path.basename(f)}: ${w}`));
      if (said && tables.size - before < said - mine.length && tables.size === before) warnings.push(`${path.basename(f)}: ${said} CREATE TABLE in the file, none read`);
    }
  }
  return { tables, warnings };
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

// The tables of both sides beside each other: [{ bare, old, new, label, schema }].
// A name that stands once on each side pairs whatever its schema. One that
// stands in two schemas pairs by schema first (the default one of each product
// is the same), then the ones left in order; its label names the schema.
function pairTables(oldTables, newTables) {
  const byBare = new Map();
  for (const [side, tables] of [['old', oldTables], ['new', newTables]]) {
    for (const t of tables.values()) {
      if (!byBare.has(t.bare)) byBare.set(t.bare, { old: [], new: [] });
      byBare.get(t.bare)[side].push(t);
    }
  }
  const out = [];
  for (const [bare, sides] of byBare) {
    const several = sides.old.length > 1 || sides.new.length > 1;
    const left = [...sides.new];
    const take = (i) => (i < 0 ? undefined : left.splice(i, 1)[0]);
    const pairs = sides.old.map((o) => ({ old: o, new: several ? take(left.findIndex((n) => n.schema === o.schema)) : take(0) }));
    for (const p of pairs) p.new ??= take(0);
    for (const n of left) pairs.push({ new: n });
    for (const p of pairs) {
      const t = p.old ?? p.new;
      out.push({ ...p, bare, label: several && t.schema ? `${t.schema}.${t.name}` : t.name, several, schema: t.schema });
    }
  }
  return out;
}

// What differs by name: { problems: [lines], allowed: [lines] }.
// An exception names a table (`orders`, `dbo.orders`) or one column of one
// table (`orders.tax`): a bare column name never excuses every table. Of a name
// that stands in two schemas, a table outside the default one is excused only
// with its schema (`history.orders`, `history.orders.tax`).
export function compareDdl(oldTables, newTables, allowed = { gone: new Set(), added: new Set() }) {
  const problems = []; const ok = [];
  const say = (allowedHere, line) => (allowedHere ? ok : problems).push(line);
  const pairs = pairTables(oldTables, newTables);
  const known = new Set(pairs.map((p) => p.bare));
  const split = (entry) => entry.match(new RegExp(PART, 'gu'))?.map((x) => unquote(x).toLowerCase()) ?? [];
  const inSchema = (written, schema) => (DEFAULT_SCHEMA.has(written) ? '' : written ?? '') === schema;
  const rule = (set) => {
    const entries = [...set].map(split);
    return {
      table: ({ bare, schema, several }) => entries.some((p) => p[p.length - 1] === bare && (several ? inSchema(p[p.length - 2], schema) : p.length === 1 || !known.has(p[p.length - 2]))),
      column: ({ bare, schema, several }, c) => entries.some((p) => p.length >= 2 && p[p.length - 1] === c && p[p.length - 2] === bare && (!several || inSchema(p[p.length - 3], schema))),
    };
  };
  const may = { gone: rule(allowed.gone), added: rule(allowed.added) };
  const onlyNew = [];
  for (const p of pairs) {
    const { old: t, new: n, label } = p;
    if (!t) { onlyNew.push(p); continue; }
    if (!n) { say(may.gone.table(p), `table ${label}: not in the new schema`); continue; }
    for (const c of t.columns) if (!n.columns.includes(c)) say(may.gone.column(p, c), `${label}.${c}: not in the new schema`);
    for (const c of n.columns) if (!t.columns.includes(c)) say(may.added.column(p, c), `${label}.${c}: only in the new schema`);
    if (t.columns.length !== n.columns.length) {
      const explained = t.columns.filter((c) => !n.columns.includes(c)).every((c) => may.gone.column(p, c))
        && n.columns.filter((c) => !t.columns.includes(c)).every((c) => may.added.column(p, c));
      say(explained, `${label}: ${t.columns.length} column(s) on the old system, ${n.columns.length} on the new`);
    }
  }
  for (const p of onlyNew) say(may.added.table(p), `table ${p.label}: only in the new schema`);
  return { problems, allowed: ok };
}
