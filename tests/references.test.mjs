import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BROAD, evaluateReferences, parseSources, referenceNotices } from '../scripts/inventory/references.mjs';

const places = (...sources) => parseSources(sources).refs.map(({ path: file, from, to, name }) => [file, name ?? (from === undefined ? null : [from, to])]);

test('「元」の書き方を読む', () => {
  assert.deepEqual(places('old/a.php:5-10'), [['old/a.php', [5, 10]]]);
  assert.deepEqual(places('`old/a.php:5`（在庫、価格）'), [['old/a.php', [5, 5]]]);
  assert.deepEqual(places('old/a.php:5〜10 在庫の確認'), [['old/a.php', [5, 10]]]);
  assert.deepEqual(places('old/a.php:10-5'), [['old/a.php', [5, 10]]]);
  assert.deepEqual(places('old/a.php#L5-L10'), [['old/a.php', [5, 10]]]);
  assert.deepEqual(places('old/a.php:5-10、20, old/lib.php:shipping()、yen()'),
    [['old/a.php', [5, 10]], ['old/a.php', [20, 20]], ['old/lib.php', 'shipping'], ['old/lib.php', 'yen']]);
  assert.deepEqual(places('src/Order.java:Order.total()', 'src/Order.php:Order::total():12', 'src/Order.php:Order::total()'),
    [['src/Order.java', 'Order.total'], ['src/Order.php', [12, 12]], ['src/Order.php', 'Order.total']]);
  assert.deepEqual(places('src/My Page.aspx.cs:10', 'old\\受注\\確認.php'), [['src/My Page.aspx.cs', [10, 10]], ['old\\受注\\確認.php', null]]);
  // As an AI or a Japanese IME writes them.
  for (const text of ['old/a.php:5～10', 'old/a.php:５－１０', 'old/a.php：5ー10行目', 'old/a.php 5-10行目', 'old/a.php（5-10行目）', 'old/a.php(5-10)', 'old/a.php の 5行目〜10行目', 'old/a.php :5-10', 'old/a.php L5-L10', 'old/a.php:5-10（5,000円以上、送料）']) {
    assert.deepEqual(parseSources([text]).unread, [], text);
    assert.deepEqual(places(text), [['old/a.php', [5, 10]]], text);
  }
  for (const text of ['old/a.php、2行目', 'old/a.php, 2', 'old/a.php,2、']) assert.deepEqual(places(text), [['old/a.php', [2, 2]]], text);
  assert.deepEqual(places('old/a.php:120,135'), [['old/a.php', [120, 120]], ['old/a.php', [135, 135]]]);
  assert.deepEqual(places('old/a.php:100-110,120-130'), [['old/a.php', [100, 110]], ['old/a.php', [120, 130]]]);
  assert.deepEqual(places('old/a.php、old/b.php（控え）'), [['old/a.php', null], ['old/b.php', null]]);
  assert.deepEqual(places('src/Order.php:App\\Services\\Order::total()', 'src/order.rb:Order#valid?'), [['src/Order.php', 'App.Services.Order.total'], ['src/order.rb', 'Order.valid?']]);
  assert.deepEqual(places('old/a.php:5、lib.php（10-12）'), [['old/a.php', [5, 5]], ['lib.php', [10, 12]]]);
  assert.deepEqual(places('old/a.php:5の在庫確認'), [['old/a.php', [5, 5]]]);
  assert.deepEqual(places('old/a.php:2;old/b.php:6'), [['old/a.php', [2, 2]], ['old/b.php', [6, 6]]]);
  assert.deepEqual(places('old/a.php:在庫確認()', 'old/a.php（在庫の確認）'), [['old/a.php', '在庫確認'], ['old/a.php', null]]);
});

test('読み取れない所は、ファイル全体や前のファイルを指したことにせず、挙げる', () => {
  for (const [text, known] of [
    ['夜間バッチの手順書', []], ['old/a.php の先頭から 3つ目の if', []], ['old/a.php:在庫の確認', []], ['old/a.php（5,000円以上）', []], ['old/a.php total の処理', []],
    ['old/a.php:2・old/b.php:6', [['old/a.php', [2, 2]]]], ['old/a.php:5 と old/b.php:6', [['old/a.php', [5, 5]]]], ['old/a.php:5、先頭から 20 番目', [['old/a.php', [5, 5]]]],
    ['old/a.php:5、2つ目の分岐', [['old/a.php', [5, 5]]]], ['old/a.php:5、100円未満は送料', [['old/a.php', [5, 5]]]], ['old/a.php:5（20行目も）', [['old/a.php', [5, 5]]]],
    ['old/a.php, lines 2-3', []], ['old/a.php、先頭の if', []], ['old/a.php:total、tax', [['old/a.php', 'total']]],
  ]) {
    assert.deepEqual(places(text), known, text);
    assert.deepEqual(parseSources([text]).unread, [text], text);
  }
});

function setup(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-relay-ref-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}
const at = (file, line, scope = '', kind = 'condition') => ({ id: `${file}:${line}`, path: file, line, scope, kind, ...(kind === 'effect' ? { category: 'db.write' } : {}) });
const scenario = (id, ...sources) => ({ id, tags: [], sources });
const lines = (n) => 'x\n'.repeat(n);

test('触れていない条件を、その機能のファイルについて行番号で挙げる', (t) => {
  const root = setup(t, { 'old/a.php': `${lines(8)}function total() {}\n${lines(20)}`, 'old/b.php': lines(9), 'old/c.php': lines(9) });
  const candidates = [at('old/a.php', 3), at('old/a.php', 6), at('old/a.php', 9, 'Order.total'), at('old/b.php', 2, '', 'effect'), at('old/c.php', 2)];
  const input = {
    root, source: '.', files: ['old/a.php', 'old/b.php', 'old/c.php'], candidates, decided: new Set(),
    features: [{ id: 'ORD', scenarios: [scenario('ORD-001', 'old/a.php:2-4', 'OLD/A.php:Order::TOTAL()')] }, { id: 'EXP', scenarios: [scenario('EXP-001', 'old/c.php:2')] }],
  };
  const r = evaluateReferences({ ...input, id: 'ORD', entryFiles: ['old/b.php'] });
  assert.deepEqual(r.counts, { candidates: 4, named: 2, decided: 0, broad: 0, untouched: 2 });
  assert.deepEqual(r.items.map((i) => [i.path, i.line, i.state]), [['old/a.php', 6, 'untouched'], ['old/b.php', 2, 'untouched']]);
  assert.deepEqual([r.bad, r.missing], [[], []]);
  assert.match(referenceNotices(r, 'ORD').join('\n'), /触れていない old\/a\.php：6行目\ninventory: 触れていない old\/b\.php：2行目 db\.write/);
  // The whole project: the other feature's file counts, and only numbers are printed.
  const all = evaluateReferences(input);
  assert.deepEqual([all.counts.candidates, all.counts.named, all.counts.untouched], [5, 3, 2]);
  assert.equal(referenceNotices(all).length, 1);
  // Another feature's scenario, or a person's decision, takes a condition off the list.
  const shared = structuredClone(input.features);
  shared[1].scenarios[0].sources.push('old/a.php:6');
  assert.deepEqual(evaluateReferences({ ...input, features: shared, id: 'ORD' }).counts.untouched, 0);
  assert.deepEqual(evaluateReferences({ ...input, decided: new Set(['old/a.php:6']), id: 'ORD' }).counts, { candidates: 3, named: 2, decided: 1, broad: 0, untouched: 0 });
});

test('ファイル全体を指しただけでは、触れたことにしない', (t) => {
  const root = setup(t, { 'old/big.php': lines(100) });
  const run = (n, source) => evaluateReferences({
    root, source: 'old', files: ['old/big.php'], candidates: Array.from({ length: n }, (_, i) => at('old/big.php', i + 1)), decided: new Set(),
    features: [{ id: 'ORD', scenarios: [scenario('ORD-001', source)] }], id: 'ORD',
  });
  assert.equal(run(BROAD, 'big.php').counts.named, BROAD); // relative to the source root
  const wide = run(BROAD + 1, 'old/big.php:1-90');
  assert.deepEqual([wide.counts.named, wide.counts.broad, wide.counts.untouched], [0, BROAD + 1, 0]);
  assert.deepEqual(wide.items[0].by, ['ORD-001']);
  assert.match(referenceNotices(wide, 'ORD').join('\n'), /1行目（まとめて指しただけ）/);
});

test('確かめられない「元」と、「元」のないシナリオを挙げる', (t) => {
  const root = setup(t, { 'old/a.php': 'x\nfunction total() {}\n', 'old/view.ctp': 'x\n' });
  const input = {
    root, source: '.', files: ['old/a.php'], candidates: [], decided: new Set(), id: 'ORD',
    features: [{ id: 'ORD', scenarios: [
      scenario('ORD-001', 'old/none.php:1'), scenario('ORD-002', 'old/a.php:3'), scenario('ORD-003', 'old/a.php:shipping()'),
      scenario('ORD-004', '手順書'), scenario('ORD-005'), { ...scenario('ORD-006'), tags: ['@変更'] },
      scenario('ORD-007', 'old/view.ctp:1', 'old/a.php:total()'), scenario('ORD-008', '../outside.php'),
    ] }],
  };
  const r = evaluateReferences(input);
  assert.deepEqual(r.bad.map((b) => [b.scenario, b.reason]), [
    ['ORD-001', 'ファイルがない'], ['ORD-002', '行がない（全 2行）'], ['ORD-003', '名前がファイルにない'], ['ORD-004', '読み取れない所がある'], ['ORD-008', 'ファイルがない'],
  ]);
  assert.deepEqual(r.missing, ['ORD-005']);
  // A file the scan does not read is named, never a clean 0.
  assert.deepEqual(r.unscanned, ['old/view.ctp']);
  assert.match(referenceNotices(r, 'ORD').join('\n'), /解析していないファイル old\/view\.ctp/);
  // status polls: it does not open the files.
  assert.deepEqual(evaluateReferences({ ...input, verify: false }).bad.map((b) => b.scenario), ['ORD-001', 'ORD-004', 'ORD-008']);
});

test('名前空間は読み飛ばすが、別のクラスの同じ名前は指さない', (t) => {
  const root = setup(t, { 'old/Order.cs': 'class Order { void Total() {} }\nclass Item { void Total() {} void Save() {} }\n' });
  const input = { root, source: '.', files: ['old/Order.cs'], candidates: [at('old/Order.cs', 1, 'Order.Total'), at('old/Order.cs', 2, 'Item.Total'), at('old/Order.cs', 2, 'Item.Save')], decided: new Set(), id: 'ORD' };
  const run = (source) => evaluateReferences({ ...input, features: [{ id: 'ORD', scenarios: [scenario('ORD-001', source)] }] });
  assert.deepEqual(run('old/Order.cs:Shop.Order.Total()').items.map((i) => i.scope), ['Item.Total', 'Item.Save']);
  const wrong = run('old/Order.cs:Shop.Order.Save()');
  assert.equal(wrong.counts.named, 0);
  assert.deepEqual(wrong.bad.map((b) => b.reason), ['この名前では条件・書き込みを絞れない（行で書く）']);
});

test('消えたファイルや長すぎる文でも落ちず、対象がないときは 0 件と言わない', (t) => {
  const root = setup(t, { 'old/a.php': 'x\n' });
  const run = (...sources) => evaluateReferences({ root, source: '.', files: ['old/a.php', 'old/gone.php'], candidates: [], decided: new Set(), id: 'ORD', features: [{ id: 'ORD', scenarios: [scenario('ORD-001', ...sources)] }] });
  const r = run(`${'とても長い説明'.repeat(60)}old/a.php:1`, 'old/gone.php:1');
  assert.deepEqual(r.bad.map((b) => b.reason), ['ファイルがない', 'ファイルを開けない']);
  assert.match(referenceNotices(run('old/none.php:1'), 'ORD')[0], /対象のファイルが分かりません/);
  assert.match(referenceNotices(r, 'ORD', false)[0], /解析が古いか不完全/);
});
