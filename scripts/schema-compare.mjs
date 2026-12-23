// @ts-check
import fs from 'node:fs';

/** @typedef {Record<string, any>} Row */
/** @typedef {{target:string, property:string, old:string, new:string, reason:string, reviewer:string}} Exception */
/** @typedef {{code:string, target:string, property:string, oldValue:string, newValue:string, line:string}} Difference */

/** @param {string} sql */
export function normalizeSql(sql) {
  // Keep quoted tokens intact, including escaped quotes and parentheses.
  const token = /'(?:''|[^'])*'|\[(?:\]\]|[^\]])*\]|"(?:""|[^"])*"|--[^\r\n]*|\/\*|\s+|./gs;
  const parts = [];
  for (let match = token.exec(sql); match; match = token.exec(sql)) {
    const t = match[0];
    if (t === '/*') {
      // SQL Server allows nested block comments.
      const delimiter = /\/\*|\*\//g;
      delimiter.lastIndex = token.lastIndex;
      let depth = 1;
      while (depth) {
        const next = delimiter.exec(sql);
        if (!next) break;
        depth += next[0] === '/*' ? 1 : -1;
      }
      token.lastIndex = depth ? sql.length : delimiter.lastIndex;
    }
    if (t.startsWith('--') || t === '/*' || /^\s/.test(t)) {
      if (parts.at(-1) !== ' ') parts.push(' ');
    } else {
      parts.push(t.startsWith("'") ? t : t.toLowerCase());
    }
  }
  let start = 0;
  let end = parts.length;
  while (start < end) {
    if (parts[start] === ' ') { start++; continue; }
    if (parts[end - 1] === ' ') { end--; continue; }
    if (parts[start] !== '(' || parts[end - 1] !== ')') break;
    let depth = 1;
    for (let i = start + 1; i < end - 1 && depth; i++) {
      if (parts[i] === '(') depth++;
      if (parts[i] === ')') depth--;
    }
    if (depth !== 1) break;
    start++;
    end--;
  }
  return parts.slice(start, end).join('');
}

// The same field list validates and projects the snapshot. Extra fields (e.g.
// generated constraint names) never enter the comparison or an exception.
/** @typedef {(value:any, path:string, errors:string[]) => any} Rule */
/** @param {string} expected @param {(value:any)=>boolean} valid @param {(value:any)=>any} [convert] @returns {Rule} */
function scalar(expected, valid, convert = v => v) {
  return (v, path, errors) => {
    if (valid(v)) return convert(v);
    errors.push(`${path}: expected ${expected}`);
  };
}
/** @param {Record<string, Rule>} fields @returns {Rule} */
function object(fields) {
  return (v, path, errors) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return errors.push(`${path}: expected object`);
    return Object.fromEntries(Object.entries(fields).map(([k, rule]) => [k, rule(v[k], `${path}.${k}`, errors)]));
  };
}
/** @param {Rule} rule @param {string[]} [unique] @param {boolean} [nonempty] @returns {Rule} */
function list(rule, unique = [], nonempty = false) {
  return (v, path, errors) => {
    if (!Array.isArray(v) || (nonempty && !v.length)) return errors.push(`${path}: expected ${nonempty ? 'nonempty ' : ''}array`);
    const seen = new Set();
    return v.map((item, i) => {
      const result = rule(item, `${path}[${i}]`, errors);
      if (unique.length) {
        const key = JSON.stringify(unique.map(k => result[k])).toLowerCase();
        if (seen.has(key)) errors.push(`${path}: duplicate ${key}`);
        seen.add(key);
      }
      return result;
    });
  };
}
/** @param {Rule} rule @returns {Rule} */
const nullable = rule => (v, path, errors) => v === null ? null : rule(v, path, errors);
/** @param {unknown} v */
const nonblank = v => typeof v === 'string' && !!v.trim();
const name = scalar('nonblank string', nonblank);
const identifier = scalar('identifier', nonblank, v => v.toLowerCase());
const definition = scalar('SQL definition', nonblank, normalizeSql);
const flag = scalar('boolean', v => typeof v === 'boolean');
const integer = scalar('integer', Number.isSafeInteger);
const identityValue = scalar('identity value', v => Number.isSafeInteger(v) || (typeof v === 'string' && /^-?\d+$/.test(v)), String);
const version = scalar('version 1', v => v === 1);
const column = object({
  name, ordinal: integer,
  type: object({ name: identifier, userType: nullable(identifier), systemType: identifier, maxLength: integer, precision: integer, scale: integer, collation: nullable(identifier) }),
  nullable: flag, identity: nullable(object({ seed: identityValue, increment: identityValue })),
  computed: nullable(object({ definition, persisted: flag })), default: nullable(object({ definition })),
});
const key = object({
  kind: scalar('primary, unique or index', v => ['primary', 'unique', 'index'].includes(v)),
  unique: flag, clustered: flag, disabled: flag, filter: nullable(definition),
  columns: list(object({ name: identifier, descending: flag, included: flag }), [], true),
});
const names = list(identifier, [], true);
const table = object({
  schema: name, name, columns: list(column, ['name'], true), keys: list(key),
  foreignKeys: list(object({ columns: names, referencedSchema: identifier, referencedTable: identifier, referencedColumns: names,
    onDelete: identifier, onUpdate: identifier, disabled: flag, notTrusted: flag })),
  checks: list(object({ definition, disabled: flag, notTrusted: flag, column: nullable(identifier) })),
  triggers: list(object({ name, events: names, insteadOf: flag, disabled: flag, definition }), ['name']),
});
const snapshot = object({
  schemaVersion: version, engine: scalar('sqlserver', v => v === 'sqlserver'), database: name, capturedAt: name,
  tables: list(table, ['schema', 'name']),
});
const approvals = object({ schemaVersion: version, exceptions: list(object({ target: name, property: name, old: name, new: name, reason: name, reviewer: name })) });

/** @param {unknown} value */
export function validateSchema(value) {
  /** @type {string[]} */
  const errors = [];
  snapshot(value, 'schema', errors);
  return errors;
}

/** @param {string} s */
const part = s => /[.[\]]/.test(s) ? `[${s.replaceAll(']', ']]')}]` : s;
/** @param {Row} row */
const label = row => row.schema ? `${part(row.schema)}.${part(row.name)}` : part(row.name);
/** @param {Row[]} rows */
const byName = rows => new Map(rows.map(row => [label(row).toLowerCase(), row]));
/** @param {Row[]} columns @returns {string[]} */
const order = columns => [...columns].sort((a, b) => a.ordinal - b.ordinal).map(c => c.name.toLowerCase());
/** @param {any[]} rows */
const multiset = rows => rows.map(r => JSON.stringify(r)).sort().map(s => JSON.parse(s));

/** @param {unknown} oldSnap @param {unknown} newSnap @param {unknown} [allowances] */
export function compareSchemas(oldSnap, newSnap, allowances = { schemaVersion: 1, exceptions: [] }) {
  /** @type {string[]} */
  const problems = [];
  /** @type {string[]} */
  const allowed = [];
  /** @type {Difference[]} */
  const differences = [];
  const before = snapshot(oldSnap, 'old', problems);
  const after = snapshot(newSnap, 'new', problems);
  const exceptions = approvals(allowances, 'schema-exceptions.json', problems);
  if (problems.length) return { problems, allowed, differences, invalid: true };
  /** @type {Exception[]} */
  const rules = exceptions.exceptions;

  /** @param {string} target @param {string} property @param {unknown} a @param {unknown} b */
  function diff(target, property, a, b) {
    const oldValue = JSON.stringify(a);
    const newValue = JSON.stringify(b);
    if (oldValue === newValue) return;
    const line = `${target} ${property}: ${oldValue} → ${newValue}`;
    const rule = rules.find(r => r.target === target && r.property === property && r.old === oldValue && r.new === newValue);
    if (rule) allowed.push(`${line}（${rule.reason}、判断者 ${rule.reviewer}）`);
    else {
      differences.push({ code: 'schema-change', target, property, oldValue, newValue, line });
      problems.push(line);
    }
  }
  /** @param {Row[]} left @param {Row[]} right @param {string} prefix @param {string} kind @param {(target:string,a:Row,b:Row)=>void} compare */
  function match(left, right, prefix, kind, compare) {
    const oldRows = byName(left);
    const newRows = byName(right);
    for (const id of new Set([...oldRows.keys(), ...newRows.keys()])) {
      const a = oldRows.get(id);
      const b = newRows.get(id);
      const target = prefix + label(a ?? b ?? {});
      if (a && b) compare(target, a, b);
      else diff(target, kind, a ?? null, b ?? null);
    }
  }
  match(before.tables, after.tables, '', 'table', (target, a, b) => {
    // Compare the order of the columns both sides have. column_id keeps the gap
    // of a dropped column, so the raw numbers differ after recreating a table.
    const shared = [a.columns, b.columns].map(order);
    /** @param {number} side @param {Row} row */
    const place = (side, row) => shared[side].filter(n => shared[1 - side].includes(n)).indexOf(row.name.toLowerCase()) + 1;
    match(a.columns, b.columns, `${target}.`, 'column', (path, x, y) => {
      diff(path, 'ordinal', place(0, x), place(1, y));
      diff(path, 'nullable', x.nullable, y.nullable);
      for (const field of ['type', 'identity', 'computed', 'default']) {
        if (x[field] && y[field]) {
          for (const k of Object.keys(x[field])) diff(path, `${field}.${k}`, x[field][k], y[field][k]);
        } else diff(path, field, x[field], y[field]);
      }
    });
    for (const kind of ['primary', 'unique', 'index']) {
      /** @param {Row} k */
      const matches = k => k.kind === kind;
      diff(target, `keys.${kind}`, multiset(a.keys.filter(matches)), multiset(b.keys.filter(matches)));
    }
    for (const field of ['foreignKeys', 'checks']) diff(target, field, multiset(a[field]), multiset(b[field]));
    match(a.triggers, b.triggers, `${target}.`, 'trigger', (path, x, y) => {
      diff(path, 'trigger.events', multiset(x.events), multiset(y.events));
      for (const k of ['insteadOf', 'disabled', 'definition']) diff(path, `trigger.${k}`, x[k], y[k]);
    });
  });
  return { problems, allowed, differences, invalid: false };
}

/** @param {string} file */
export function readSchemaJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch (error) { throw new Error(`${file}: ${error}`); }
}
