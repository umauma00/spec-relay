import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir, write } from './helpers.mjs';
import { compareSchemas, normalizeSql, validateSchema } from '../scripts/schema-compare.mjs';
import { accept, ddl, finish, parseArgs, status } from '../scripts/bdd.mjs';

function fixture() {
  const table = schema => ({
    schema, name: 'Orders',
    columns: ['Total', 'Id'].map((name, i) => ({
      name, ordinal: i + 1, nullable: false,
      type: { name: 'decimal', userType: null, systemType: 'decimal', maxLength: 9, precision: 18, scale: i ? 0 : 2, collation: null },
      identity: i ? { seed: '1', increment: '1' } : null,
      computed: null, default: i ? null : { definition: '((0))' },
    })),
    keys: [{ kind: 'primary', unique: true, clustered: true, disabled: false, filter: null,
      columns: ['Id', 'Total'].map(name => ({ name, descending: false, included: false })) }],
    foreignKeys: [{ columns: ['Id'], referencedSchema: 'dbo', referencedTable: 'Parent', referencedColumns: ['Id'],
      onDelete: 'NO_ACTION', onUpdate: 'NO_ACTION', disabled: false, notTrusted: false }],
    checks: [{ definition: '(Total >= 0)', disabled: false, notTrusted: false, column: 'Total' }],
    triggers: [{ name: 'Audit', events: ['INSERT', 'UPDATE'], insteadOf: false, disabled: false, definition: "SELECT 'a  b'" }],
  });
  return { schemaVersion: 1, engine: 'sqlserver', database: 'old_spec_relay', capturedAt: '2026-12-10T00:00:00Z', tables: ['dbo', 'other'].map(table) };
}

const approval = { target: 'dbo.Orders.Total', property: 'type.scale', old: '2', new: '0', reason: '整数のみ', reviewer: '田中' };
const rules = changes => ({ schemaVersion: 1, exceptions: [{ ...approval, ...changes }] });
const changed = () => {
  const next = fixture();
  next.tables[0].columns[0].type.scale = 0;
  return next;
};

test('scale, nullability and primary key are separate and scoped by schema', () => {
  const next = changed();
  next.tables[1].columns[0].nullable = true;
  next.tables[0].keys = [];
  next.tables.reverse();
  const result = compareSchemas(fixture(), next);
  assert.deepEqual(result.differences.map(d => [d.target, d.property]), [
    ['dbo.Orders.Total', 'type.scale'], ['dbo.Orders', 'keys.primary'], ['other.Orders.Total', 'nullable'],
  ]);
  assert.equal(result.problems.length, 3);
});

test('a gap left by a dropped column and an added column do not move the other columns', () => {
  const old = fixture();
  // The old database once dropped its second column: column_id 1, 3.
  old.tables[0].columns[1].ordinal = 3;
  assert.deepEqual(compareSchemas(old, fixture()).differences, []);
  const next = fixture();
  next.tables[0].columns[1].ordinal = 3;
  next.tables[0].columns.push({ ...structuredClone(next.tables[0].columns[0]), name: 'Added', ordinal: 2 });
  assert.deepEqual(compareSchemas(old, next).differences.map(d => [d.target, d.property]), [['dbo.Orders.Added', 'column']]);
});

test('type, ordinal, identity, defaults, computed columns and trigger properties', () => {
  const next = fixture();
  const t = next.tables[0];
  Object.assign(t.columns[0].type, { name: 'Money', systemType: 'money', userType: 'Price', precision: 19, maxLength: 10, collation: 'Japanese_CI_AS' });
  t.columns[0].ordinal = 3;
  t.columns[1].identity.seed = '9007199254740993';
  t.columns[0].default.definition = '(1)';
  t.columns[0].computed = { definition: 'Id+1', persisted: true };
  Object.assign(t.triggers[0], { disabled: true, events: ['DELETE'], definition: "SELECT 'a b'" });
  assert.deepEqual(compareSchemas(fixture(), next).differences.map(d => d.property).sort(), [
    'ordinal', 'ordinal', 'type.name', 'type.systemType', 'type.userType', 'type.precision', 'type.maxLength', 'type.collation',
    'identity.seed', 'default.definition', 'computed', 'trigger.disabled', 'trigger.events', 'trigger.definition',
  ].sort());
});

test('constraint names and collection order are ignored, content and multiplicity matter', () => {
  const next = fixture();
  const t = next.tables[0];
  t.schema = 'DBO';
  t.name = 'ORDERS';
  t.columns[0].name = 'total';
  t.columns[0].type.name = 'Decimal';
  t.columns[0].default = { name: 'DF__auto', definition: '(0)' };
  t.triggers[0].events.reverse();
  for (const item of [t.keys[0], t.foreignKeys[0], t.checks[0]]) item.name = 'auto';
  assert.deepEqual(compareSchemas(fixture(), next).problems, []);
  for (const mutate of [
    k => k.keys[0].columns.reverse(), k => { k.keys[0].columns[0].included = true; },
    k => { k.keys[0].columns[0].descending = true; }, k => { k.keys[0].unique = false; },
    k => { k.keys[0].filter = 'Id > 0'; }, k => { k.foreignKeys[0].referencedColumns = ['Other']; },
    k => { k.foreignKeys[0].onDelete = 'CASCADE'; }, k => { k.foreignKeys[0].onUpdate = 'CASCADE'; },
    k => { k.foreignKeys[0].disabled = true; }, k => { k.foreignKeys[0].notTrusted = true; },
    k => k.checks.pop(), k => k.checks.push(k.checks[0]), k => { k.checks[0].definition = 'Total > 0'; },
  ]) {
    const copy = structuredClone(next);
    mutate(copy.tables[0]);
    assert.equal(compareSchemas(next, copy).differences.length, 1, String(mutate));
  }
});

test('table and column additions and removals', () => {
  const next = fixture();
  next.tables[1].schema = 'third';
  next.tables[0].columns[0].name = 'Amount';
  assert.deepEqual(compareSchemas(fixture(), next).differences.map(d => d.property), ['column', 'column', 'table', 'table']);
});

test('SQL normalization preserves escaped literals and independent parentheses', () => {
  assert.equal(normalizeSql(" (( CAST(  'A''(  b' AS   varchar) )) "), "cast( 'A''(  b' as varchar)");
  assert.equal(normalizeSql('(0)'), normalizeSql('((0))'));
  assert.equal(normalizeSql('(X) + (Y)'), '(x) + (y)');
  assert.notEqual(normalizeSql("('a  b')"), normalizeSql("('a b')"));
  assert.notEqual(normalizeSql("'A'"), normalizeSql("'a'"));
});

test('SQL comments separate tokens without changing quoted text', () => {
  assert.equal(normalizeSql("SELECT/* outer /* inner */ note */1 -- end\r\n  FROM t"), 'select 1 from t');
  assert.equal(normalizeSql("/* before */ ((0)) -- after"), '0');
  assert.equal(normalizeSql("SELECT 'A''--  /* B */'"), "select 'A''--  /* B */'");
  assert.equal(normalizeSql('SELECT [a--b], "x/*y*/"'), 'select [a--b], "x/*y*/"');
});

test('approvals bind the exact normalized change and require a decision', () => {
  const result = compareSchemas(fixture(), changed(), rules());
  assert.deepEqual(result.problems, []);
  assert.match(result.allowed[0], /田中/);
  for (const edit of [{ new: '1' }, { old: '3' }, { target: 'Orders.Total' }, { property: 'scale' }]) {
    assert.equal(compareSchemas(fixture(), changed(), rules(edit)).differences.length, 1);
  }
  for (const bad of [null, {}, rules({ reason: undefined }), rules({ reviewer: ' ' }), rules({ old: 2 })]) {
    assert.match(compareSchemas(fixture(), changed(), bad).problems.join(), /schema-exceptions/);
  }
});

test('incomplete or ambiguous metadata cannot pass even self comparison', () => {
  for (const mutate of [
    s => { s.schemaVersion = 2; }, s => { s.engine = 'mysql'; }, s => s.tables.push(s.tables[0]),
    s => s.tables[0].columns.push(s.tables[0].columns[0]), s => { delete s.tables[0].keys; },
    s => { s.tables[0].checks[0].definition = null; }, s => { s.tables[0].columns[0].default.definition = null; },
    s => { s.tables[0].columns[0].computed = { persisted: true, definition: null }; },
    s => { s.tables[0].triggers[0].definition = null; }, s => { delete s.tables[0].columns[0].type.collation; },
  ]) {
    const snap = fixture();
    mutate(snap);
    assert.ok(validateSchema(snap).length, String(mutate));
    assert.ok(compareSchemas(snap, snap).invalid);
  }
});

const paths = { schemaOld: 'before.json', schemaNew: 'after.json' };
test('ddl combines name and detail checks, distinguishes invalid input from differences', () => {
  const root = tempDir();
  write(root, 'old.sql', 'create table Orders (Total decimal(18,2))');
  write(root, 'new.sql', 'create table Orders (Total decimal(18,0))');
  const opts = parseArgs(['ddl', '--old', 'old.sql', '--new', 'new.sql', '--schema-old', paths.schemaOld, '--schema-new', paths.schemaNew]);
  assert.equal(ddl(root, opts).code, 2);
  write(root, paths.schemaOld, JSON.stringify(fixture()));
  for (const text of ['{', '{}']) {
    write(root, paths.schemaNew, text);
    assert.equal(ddl(root, opts).code, 2);
  }
  write(root, paths.schemaNew, JSON.stringify(changed()));
  assert.equal(ddl(root, { ...opts, schemaNew: undefined }).code, 2);
  const result = ddl(root, opts);
  assert.equal(result.code, 1);
  assert.match(result.problems.join(), /type.scale/);
  assert.deepEqual(result.counts.schema, { old: 2, new: 2 });
  write(root, 'migration/schema-exceptions.json', JSON.stringify(rules()));
  const approved = ddl(root, opts);
  assert.equal(approved.code, 0);
  assert.equal(approved.allowed.length, 1);
  assert.notEqual(approved.schemaHash, result.schemaHash);
});

test('finish and accept require requested metadata without DDL and status reads the saved files', () => {
  const root = tempDir();
  write(root, 'migration/survey/database.md', 'SQL Server詳細比較：必要\n');
  for (const command of [finish, accept]) assert.match(command(root).problems.join(), /--schema-old/);
  write(root, paths.schemaOld, JSON.stringify(fixture()));
  write(root, paths.schemaNew, JSON.stringify(fixture()));
  const report = finish(root, paths);
  assert.match(fs.readFileSync(report.file, 'utf8'), /旧 2 表、新 2 表/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'migration/runs/finish.json'))).schemaPaths, paths);
  write(root, paths.schemaNew, JSON.stringify(changed()));
  assert.match(status(root).finishProblems.join(), /type.scale/);
  write(root, 'migration/schema-exceptions.json', JSON.stringify(rules()));
  assert.match(fs.readFileSync(finish(root, paths).file, 'utf8'), /判断済み：.*田中/);
  write(root, 'migration/survey/database.md', '<!-- SQL Server詳細比較：必要 -->\nSQL Server詳細比較：不要\n');
  assert.doesNotMatch(finish(root).problems.join(), /--schema-old/);
});

test('ddl CLI identifies detailed exceptions separately from design.md', async t => {
  const { main } = await import('../scripts/bdd-cli.mjs');
  const root = tempDir();
  const lines = [];
  t.mock.method(console, 'log', line => lines.push(line));
  write(root, paths.schemaOld, JSON.stringify(fixture()));
  write(root, paths.schemaNew, JSON.stringify(changed()));
  write(root, 'migration/schema-exceptions.json', JSON.stringify(rules()));
  assert.equal(await main(['ddl', '--root', root, '--schema-old', paths.schemaOld, '--schema-new', paths.schemaNew]), 0);
  assert.match(lines.join(), /schema-exceptions.json.*type.scale/);
  assert.doesNotMatch(lines.join(), /design.md|old DDL/);
});
