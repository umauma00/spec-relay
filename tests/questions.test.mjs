import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { adviceProblems, finish, hasRecommendation, migrateQuestions, noAdvice, ruleProblems, runningQuestions, runningQuestionsFrom, status } from '../scripts/bdd.mjs';
import { QUESTIONS_JSON, isOpenQuestion, loadRunningQuestions, renderQuestionsMarkdown, syncQuestionsMarkdown, validateQuestionsJson } from '../scripts/questions.mjs';
import { answersPrompt, pageHtml, questions as canvasQuestions, state as canvasState } from '../scripts/canvas.mjs';
import { tempDir, write } from './helpers.mjs';

const MD = `# 進行中の質問

## 進行中の質問

### R1 シナリオ：帳票の印刷

- **分類**：シナリオ
- **質問**：帳票の印刷を確かめられません。
- **根拠**：\`migration/runs/old/ORD.json\`
- **推奨**：@手動
- **理由**：決まり 通らない1：専用プリンターが要る
- **探したこと**：\`print\` を old/ で検索
- **答え**：（未回答）

### R2 そのほか：切り替えの日

- **分類**：そのほか
- **質問**：切り替えは連休の前と後、どちらにしますか。
- **根拠**：\`migration/plan.md\`
- **推奨**：なし（材料がない）
- **理由**：決まりなし：どちらにも傾く材料がない
- **探したこと**：人にしか分からない：業務の都合
- **答え**：連休の後
`;

const repo = (md = MD) => {
  const root = tempDir();
  write(root, 'migration/kit.json', JSON.stringify({ oldSystem: 'runs' }));
  if (md !== null) write(root, 'migration/questions.md', md);
  return root;
};
const readJson = (root) => JSON.parse(fs.readFileSync(path.join(root, QUESTIONS_JSON), 'utf8'));
const writeJson = (root, data) => write(root, QUESTIONS_JSON, typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`);

test('questions migrate: the structured fields move into JSON as enums, questions.md becomes its view', () => {
  const root = repo();
  assert.equal(migrateQuestions(root).code, 0);
  const data = readJson(root);
  assert.equal(data.kind, 'spec-relay-questions');
  assert.deepEqual(data.questions.map((q) => [q.id, q.recommendation.kind, q.rule, q.answer.state]), [
    ['R1', 'recommended', { kind: 'rule', ids: ['通らない1'] }, 'open'],
    ['R2', 'none', { kind: 'none' }, 'answered'],
  ]);
  assert.equal(data.questions[0].reason, '専用プリンターが要る', 'the rule prefix leaves the reason text');
  assert.equal(data.questions[1].recommendation.text, '材料がない');
  // The view reads back as the same questions through the legacy reading.
  const view = runningQuestions(fs.readFileSync(path.join(root, 'migration/questions.md'), 'utf8'));
  assert.deepEqual(view.map((q) => [q.heading, q.recommendation, q.reason, q.answer]), [
    ['R1 シナリオ：帳票の印刷', '@手動', '決まり 通らない1：専用プリンターが要る', '（未回答）'],
    ['R2 そのほか：切り替えの日', 'なし（材料がない）', '決まりなし：どちらにも傾く材料がない', '連休の後'],
  ]);
  // Migrating again is refused, so an older view never overwrites answers.
  assert.equal(migrateQuestions(root).code, 1);
});

test('questions.json is the record: status, finish and the canvas read it, not the view', () => {
  const root = repo();
  migrateQuestions(root);
  assert.doesNotMatch(status(root).problems.join('\n'), /differs from/, 'the view just made matches the record');
  // Editing the view alone changes nothing, and status and finish say the view no longer matches.
  write(root, 'migration/questions.md', '# 進行中の質問\n\n## 進行中の質問\n');
  let st = status(root);
  assert.deepEqual(st.waiting, { questions: ['R1'], withoutRecommendation: 0 });
  assert.doesNotMatch(st.problems.join('\n'), /進行中の質問/);
  assert.match(st.problems.join('\n'), /questions\.md differs from migration\/questions\.json.*questions sync/);
  assert.match(finish(root).problems.join('\n'), /questions\.md differs from/);
  assert.match(finish(root).problems.join('\n'), /questions\.json 「進行中の質問」 not answered yet: R1/);
  assert.deepEqual(canvasQuestions(root).map((q) => [q.heading, q.open]), [['R1 シナリオ：帳票の印刷', true], ['R2 そのほか：切り替えの日', false]]);
  // The canvas tells the orchestrator to write the answer into the JSON.
  const prompt = answersPrompt(root, [{ index: 0, heading: 'R1 シナリオ：帳票の印刷', choice: 'recommended', text: '' }]);
  assert.equal(prompt.ok, true);
  assert.match(prompt.prompt, /questions\.json が正です/);
  // Answering in the JSON and syncing brings the view back.
  const data = readJson(root);
  data.questions[0].answer = { state: 'answered', text: '推奨どおり：@手動' };
  writeJson(root, data);
  assert.equal(syncQuestionsMarkdown(root).code, 0);
  assert.match(fs.readFileSync(path.join(root, 'migration/questions.md'), 'utf8'), /答え\*\*：推奨どおり：@手動/);
  st = status(root);
  assert.deepEqual(st.waiting.questions, []);
  assert.doesNotMatch(finish(root).problems.join('\n'), /進行中の質問/);
});

test('without questions.json the Markdown is read as before', () => {
  const root = repo();
  const loaded = loadRunningQuestions(root, runningQuestions);
  assert.equal(loaded.source, 'markdown');
  assert.deepEqual(loaded.questions.map((q) => q.heading), ['R1 シナリオ：帳票の印刷', 'R2 そのほか：切り替えの日']);
  assert.deepEqual(status(root).waiting.questions, ['R1']);
  // Sync without the JSON is a clear refusal, not a rewrite.
  const r = syncQuestionsMarkdown(root);
  assert.equal(r.code, 1);
  assert.match(r.problems.join('\n'), /questions migrate/);
});

test('the enums decide, not the words: 推奨なし and the rule need no natural-language guessing', () => {
  const none = { heading: 'R1 そのほか：x', category: 'そのほか', recommendation: 'なしのまま進める', recommendationKind: 'none', reason: '材料がない', rule: { kind: 'none' }, evidence: '' };
  assert.equal(noAdvice(none), true);
  assert.equal(hasRecommendation(none), false);
  assert.deepEqual(adviceProblems([none], 'w'), [], 'kind none needs no file in 根拠, whatever the text says');
  const recommended = { ...none, recommendationKind: 'recommended', recommendation: 'なしのまま進める', evidence: '`old/a.php`' };
  assert.equal(hasRecommendation(recommended), true, 'a recommendation whose text starts with なし is still one');
  // The rule field is checked against the table without parsing 理由.
  const q = (rule, recommendation = '@手動') => ({ heading: 'R1 シナリオ：x', category: 'シナリオ', reason: '専用プリンターが要る', rule, recommendation });
  assert.deepEqual(ruleProblems([q({ kind: 'rule', ids: ['通らない1'] })], 'w'), []);
  assert.deepEqual(ruleProblems([q({ kind: 'off', ids: ['通らない2'] })], 'w'), []);
  assert.deepEqual(ruleProblems([q({ kind: 'none' })], 'w'), []);
  assert.match(ruleProblems([q(null)], 'w').join('\n'), /does not start with 決まり/);
  assert.match(ruleProblems([q({ kind: 'rule', ids: ['外部1'] })], 'w').join('\n'), /does not have for that 分類/);
  assert.match(ruleProblems([q({ kind: 'rule', ids: ['通らない1'] }, '段階2')], 'w').join('\n'), /does not follow the rule/);
});

test('a broken questions.json is a clear problem in status and finish, never a silent fall back', () => {
  const root = repo();
  writeJson(root, '{ not json');
  let st = status(root);
  assert.match(st.problems.join('\n'), /questions\.json is not JSON/);
  assert.match(finish(root).problems.join('\n'), /questions\.json is not JSON/);
  assert.deepEqual(canvasQuestions(root), []);
  // A schema violation names the field and the question.
  writeJson(root, { kind: 'spec-relay-questions', version: 1, questions: [{ id: 'R1', title: 'x', category: 'シナリオ', question: '', evidence: '', recommendation: { kind: 'maybe', text: '' }, reason: '', rule: { kind: 'rule', ids: [] }, searched: '', answer: { state: 'answered', text: '' }, extra: 1 }] });
  st = status(root);
  const problems = st.problems.join('\n');
  assert.match(problems, /unknown field "extra"/);
  assert.match(problems, /"recommendation" is not/);
  assert.match(problems, /"rule" is not/);
  assert.match(problems, /"answered" but its text is empty/);
  assert.equal(syncQuestionsMarkdown(root).code, 1);
});

test('validateQuestionsJson and the view rendering', () => {
  assert.deepEqual(validateQuestionsJson({ kind: 'spec-relay-questions', version: 1, questions: [] }), []);
  assert.match(validateQuestionsJson({ kind: 'x', version: 2, questions: {} }).join('\n'), /"kind" is not/);
  assert.match(validateQuestionsJson(null).join('\n'), /not a JSON object/);
  const dup = { id: 'R1', title: '', category: '', question: '', evidence: '', recommendation: { kind: 'none', text: '' }, reason: '', rule: null, searched: '', answer: { state: 'open', text: '' } };
  assert.match(validateQuestionsJson({ kind: 'spec-relay-questions', version: 1, questions: [dup, dup] }).join('\n'), /there twice/);
  assert.match(renderQuestionsMarkdown({ questions: [dup] }), /### R1\n/);
  // Migrating a repository with no questions.md yet starts an empty record.
  const root = repo(null);
  assert.equal(migrateQuestions(root).code, 0);
  assert.deepEqual(runningQuestionsFrom(root).questions, []);
});

test('questions migrate: title leading "s" is kept, heading IDs require boundaries, duplicates and extra elements abort, and write failure rolls back', () => {
  // Leading "s" after colon (previously broken by \s turning into s in template literal).
  const keepS = repo(`# 進行中の質問

## 進行中の質問

### R1 シナリオ：session の保持

- **分類**：シナリオ
- **質問**：session をどう扱いますか。
- **根拠**：\`migration/runs/old/ORD.json\`
- **推奨**：@手動
- **理由**：決まり 通らない1：画面に残らない
- **探したこと**：\`session\` を old/ で検索
- **答え**：（未回答）
`);
  assert.equal(migrateQuestions(keepS).code, 0);
  assert.equal(readJson(keepS).questions[0].title, 'session の保持');

  // R1a must not become R1; it gets a freshId while keeping R1a in text.
  const boundary = repo(`# 進行中の質問

## 進行中の質問

### R1a シナリオ：境界確認

- **分類**：シナリオ
- **質問**：q
- **根拠**：\`old/a.php\`
- **推奨**：@手動
- **理由**：決まり 通らない1：r
- **探したこと**：\`a\` を old/ で検索
- **答え**：（未回答）
`);
  assert.equal(migrateQuestions(boundary).code, 0);
  const bq = readJson(boundary).questions[0];
  assert.equal(bq.id, 'R1');
  assert.match(bq.title, /R1a/);

  // Template default comment and （例） blocks are allowed and do not abort.
  const tpl = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../templates/migration/questions.md'), 'utf8');
  const withTplAndExample = repo(`${tpl}

### R9 （例）見本

- **分類**：そのほか
- **メモ**：例の中は無視される
`);
  assert.equal(migrateQuestions(withTplAndExample).code, 0);
  assert.deepEqual(readJson(withTplAndExample).questions, []);

  // A repository set up from an earlier template has the kit's older comment: it migrates too.
  const olderTemplate = repo(`# 進行中の質問\n\n<!-- spec-relay: 機能を作っている間に出た質問（以前のテンプレートの文言） -->\n\n## 進行中の質問\n\n${MD.split('## 進行中の質問\n\n')[1]}`);
  assert.equal(migrateQuestions(olderTemplate).code, 0, 'an older kit comment is not a loss');
  assert.deepEqual(readJson(olderTemplate).questions.map((q) => q.id), ['R1', 'R2']);

  // Duplicate IDs (including R1 vs R01) and R0 abort without writing either file.
  for (const [label, md, re] of [
    ['dup R1', `${MD}\n### R1 シナリオ：重複\n\n- **分類**：シナリオ\n- **質問**：q\n- **根拠**：\`a.php\`\n- **推奨**：@手動\n- **理由**：決まり 通らない1：r\n- **探したこと**：\`a\`\n- **答え**：（未回答）\n`, /duplicate|twice/],
    ['R0', MD.replace('### R1', '### R0'), /R1 with no leading zeros/],
    ['R01 + R1', `${MD}\n### R01 シナリオ：ゼロ埋め\n\n- **分類**：シナリオ\n- **質問**：q\n- **根拠**：\`a.php\`\n- **推奨**：@手動\n- **理由**：決まり 通らない1：r\n- **探したこと**：\`a\`\n- **答え**：（未回答）\n`, /R1 with no leading zeros|duplicate|twice/],
    ['extra bullet', MD.replace('- **答え**：（未回答）', '- **メモ**：消える\n- **答え**：（未回答）'), /bullet "メモ"/],
    ['extra section', `${MD}\n## メモ\n\n残したい内容\n`, /section "## メモ"/],
    ['custom HTML comment', `<!-- 個別メモ -->\n${MD}`, /HTML comment/],
    ['extra prose', `${MD}\n追記テキスト\n`, /extra content/],
    ['field twice', MD.replace('- **推奨**：@手動', '- **推奨**：@手動\n- **推奨**：@元で未確認'), /「推奨」 appears twice/],
    ['nested list', MD.replace('- **根拠**：`migration/runs/old/ORD.json`', '- **根拠**：次の2つ\n  - `a.php`\n  - `b.php`'), /nested list, code block or table/],
  ]) {
    const r = repo(md);
    const res = migrateQuestions(r);
    assert.equal(res.code, 1, label);
    assert.match(res.problems.join('\n'), re, label);
    assert.equal(fs.existsSync(path.join(r, QUESTIONS_JSON)), false, `${label}: JSON must not be written`);
    assert.equal(fs.readFileSync(path.join(r, 'migration/questions.md'), 'utf8'), md, `${label}: MD must stay untouched`);
  }

  // Write failure on questions.md rolls back the newly created questions.json.
  const rb = repo();
  const origWrite = fs.writeFileSync;
  fs.writeFileSync = function patched(target, ...rest) {
    if (String(target).endsWith(path.join('migration', 'questions.md'))) throw new Error('disk full');
    return origWrite.call(this, target, ...rest);
  };
  try {
    const res = migrateQuestions(rb);
    assert.equal(res.code, 1);
    assert.match(res.problems.join('\n'), /disk full/);
    assert.equal(fs.existsSync(path.join(rb, QUESTIONS_JSON)), false, 'questions.json is rolled back');
    assert.equal(fs.readFileSync(path.join(rb, 'migration/questions.md'), 'utf8'), MD);
  } finally {
    fs.writeFileSync = origWrite;
  }
});

test('questions migrate normalizes rule prefixes and all NO_ADVICE spellings without doubling or broken parens', () => {
  const cases = [
    ['決まり 通らない1 ：理由A', { kind: 'rule', ids: ['通らない1'] }, '理由A', '決まり 通らない1：理由A'],
    ['決まり 通らない1、 通らない2：理由B', { kind: 'rule', ids: ['通らない1', '通らない2'] }, '理由B', '決まり 通らない1、通らない2：理由B'],
    ['**決まり `通らない1`**：`old/a.php` のせい', { kind: 'rule', ids: ['通らない1'] }, '`old/a.php` のせい', '決まり 通らない1：`old/a.php` のせい'],
    ['_決まりから外す（**通らない2**）_ ：理由C', { kind: 'off', ids: ['通らない2'] }, '理由C', '決まりから外す（通らない2）：理由C'],
    ['**決まりなし** ：理由D', { kind: 'none' }, '理由D', '決まりなし：理由D'],
  ];
  cases.forEach(([rawReason, expectedRule, expectedReason, expectedRendered], i) => {
    const r = repo(`# 進行中の質問\n\n## 進行中の質問\n\n### R${i + 1} シナリオ：ケース${i + 1}\n\n- **分類**：シナリオ\n- **質問**：q\n- **根拠**：\`old/a.php\`\n- **推奨**：@手動\n- **理由**：${rawReason}\n- **探したこと**：\`a\` を old/ で検索\n- **答え**：（未回答）\n`);
    assert.equal(migrateQuestions(r).code, 0, rawReason);
    const q = readJson(r).questions[0];
    assert.deepEqual(q.rule, expectedRule, rawReason);
    assert.equal(q.reason, expectedReason, rawReason);
    const rendered = runningQuestions(fs.readFileSync(path.join(r, 'migration/questions.md'), 'utf8'))[0];
    assert.equal(rendered.reason, expectedRendered, rawReason);
  });

  const noneCases = [
    ['なし', ''],
    ['無し', ''],
    ['特になし', ''],
    ['ない', ''],
    ['（ない）', ''],
    ['分からない', ''],
    ['わからない', ''],
    ['判断できない', ''],
    ['不明', ''],
    ['none', ''],
    ['N/A', ''],
    ['（なし（材料がない））', '材料がない'],
    ['（なし）（材料がない）', '材料がない'],
    ['（判断できない：材料不足）', '材料不足'],
    ['分からない（業務の都合）', '業務の都合'],
    ['（推奨なし）', ''],
  ];
  noneCases.forEach(([rawRec, expectedText], i) => {
    const r = repo(`# 進行中の質問\n\n## 進行中の質問\n\n### R${i + 1} そのほか：なし${i + 1}\n\n- **分類**：そのほか\n- **質問**：q\n- **根拠**：\`old/a.php\`\n- **推奨**：${rawRec}\n- **理由**：決まりなし：材料がない\n- **探したこと**：人にしか分からない：業務の都合\n- **答え**：（未回答）\n`);
    assert.equal(migrateQuestions(r).code, 0, rawRec);
    const q = readJson(r).questions[0];
    assert.equal(q.recommendation.kind, 'none', rawRec);
    assert.equal(q.recommendation.text, expectedText, rawRec);
  });
});

test('answerState drives open detection across status, finish, and canvas; validate rejects open with text', () => {
  const root = repo(null);
  writeJson(root, {
    kind: 'spec-relay-questions',
    version: 1,
    questions: [{
      id: 'R1', title: '意図的に未回答と記入', category: 'そのほか', question: 'q', evidence: '',
      recommendation: { kind: 'none', text: '' }, reason: '材料がない', rule: { kind: 'none' },
      searched: '人にしか分からない：都合', answer: { state: 'answered', text: '（未回答）' },
    }],
  });
  const loaded = runningQuestionsFrom(root);
  assert.equal(loaded.questions.length, 1);
  assert.equal(isOpenQuestion(loaded.questions[0]), false);
  assert.deepEqual(status(root).waiting.questions, []);
  assert.doesNotMatch(finish(root).problems.join('\n'), /not answered yet/);
  assert.equal(canvasQuestions(root)[0].open, false);

  // state: open with non-empty text is rejected.
  const badOpen = validateQuestionsJson({
    kind: 'spec-relay-questions',
    version: 1,
    questions: [{
      id: 'R1', title: 'x', category: 'そのほか', question: '', evidence: '',
      recommendation: { kind: 'none', text: '' }, reason: 'r', rule: null,
      searched: '', answer: { state: 'open', text: '下書き' },
    }],
  });
  assert.match(badOpen.join('\n'), /"open" but its text is not empty/);
});

test('renderQuestionsMarkdown normalizes title/category newlines and indents multiline bodies safely', () => {
  const data = {
    kind: 'spec-relay-questions',
    version: 1,
    questions: [{
      id: 'R1',
      title: '1行目\n2行目',
      category: 'その\nほか',
      question: '質問1行目\n### R99 偽物\n- **答え**：偽の答え\n<!-- 隠れる -->',
      evidence: '`a.php`\n`b.php`',
      recommendation: { kind: 'recommended', text: '案A\n詳細' },
      reason: '理由1\n- **推奨**：偽',
      rule: { kind: 'none' },
      searched: '`foo`\nold/',
      answer: { state: 'answered', text: '回答1行目\n回答2行目' },
    }],
  };
  const md = renderQuestionsMarkdown(data);
  assert.match(md, /^### R1 その ほか：1行目 2行目$/m);
  assert.match(md, /^- \*\*分類\*\*：その ほか$/m);
  assert.match(md, /^ {2}### R99 偽物$/m);
  assert.match(md, /^ {2}- \*\*答え\*\*：偽の答え$/m);
  assert.doesNotMatch(md, /<!-- 隠れる/);
  const parsed = runningQuestions(md);
  assert.equal(parsed.length, 1, 'injected ### heading must not split the question');
  assert.equal(parsed[0].answer, '回答1行目 回答2行目', 'injected - **答え**： must not overwrite the real answer');
  assert.match(parsed[0].question, /### R99 偽物/);
  assert.match(parsed[0].question, /&lt;!-- 隠れる -->/);
});

test('validation nits: R0/R01 numeric duplicates, rule.ids whitespace/duplicates, empty reason with rule, rule/none mismatch, EISDIR vs JSON parse, JSON status field names', () => {
  const base = (over = {}) => ({
    id: 'R1', title: 't', category: 'シナリオ', question: 'q', evidence: '`old/a.php`',
    recommendation: { kind: 'recommended', text: '@手動' }, reason: '理由', rule: { kind: 'rule', ids: ['通らない1'] },
    searched: '`a` old/', answer: { state: 'open', text: '' }, ...over,
  });
  assert.match(validateQuestionsJson({ kind: 'spec-relay-questions', version: 1, questions: [base({ id: 'R0' })] }).join('\n'), /starting at R1/);
  assert.match(validateQuestionsJson({ kind: 'spec-relay-questions', version: 1, questions: [base({ id: 'R1' }), base({ id: 'R01' })] }).join('\n'), /id number 1 is there twice/);
  assert.match(validateQuestionsJson({ kind: 'spec-relay-questions', version: 1, questions: [base({ rule: { kind: 'rule', ids: ['通らない 1'] } })] }).join('\n'), /without whitespace/);
  assert.match(validateQuestionsJson({ kind: 'spec-relay-questions', version: 1, questions: [base({ rule: { kind: 'rule', ids: [' 通らない1'] } })] }).join('\n'), /without whitespace/);
  assert.match(validateQuestionsJson({ kind: 'spec-relay-questions', version: 1, questions: [base({ rule: { kind: 'rule', ids: ['通らない1', '通らない1'] } })] }).join('\n'), /duplicate id/);

  // Empty or placeholder reason with a rule must not slip past adviceProblems.
  for (const emptyReason of ['', '   ', '（未記入）', '（例）']) {
    const r = repo(null);
    writeJson(r, { kind: 'spec-relay-questions', version: 1, questions: [base({ reason: emptyReason })] });
    const problems = adviceProblems(runningQuestionsFrom(r).questions, 'w', { json: true });
    assert.match(problems.join('\n'), /without "reason"/, `reason=${JSON.stringify(emptyReason)}`);
  }

  // rule.kind rule/off with recommendation.kind none is rejected in ruleProblems.
  for (const kind of ['rule', 'off']) {
    const r = repo(null);
    writeJson(r, { kind: 'spec-relay-questions', version: 1, questions: [base({ category: 'そのほか', rule: { kind, ids: ['通らない1'] }, recommendation: { kind: 'none', text: '材料なし' } })] });
    assert.match(ruleProblems(runningQuestionsFrom(r).questions, 'w', undefined, { json: true }).join('\n'), /"recommendation\.kind" is "none" while "rule\.kind" is "rule" or "off"/);
  }

  // status uses questions.json field names on the JSON path (and prefers q.id for waiting).
  const jsonStatus = repo(null);
  writeJson(jsonStatus, { kind: 'spec-relay-questions', version: 1, questions: [base({ category: '', evidence: '', reason: '', rule: null, searched: '' })] });
  const st = status(jsonStatus);
  assert.deepEqual(st.waiting.questions, ['R1']);
  const joined = st.problems.join('\n');
  assert.match(joined, /without "reason"/);
  assert.match(joined, /whose "evidence" names no file/);
  assert.match(joined, /whose "category" is empty/);
  assert.match(joined, /without a real "searched"/);

  // EISDIR read error is separated from JSON parse error.
  const dirRoot = repo(null);
  fs.mkdirSync(path.join(dirRoot, QUESTIONS_JSON), { recursive: true });
  const readErr = loadRunningQuestions(dirRoot, runningQuestions).problems.join('\n');
  assert.match(readErr, /could not be read \(EISDIR/);
  assert.doesNotMatch(readErr, /is not JSON/);
  assert.match(syncQuestionsMarkdown(dirRoot).problems.join('\n'), /could not be read \(EISDIR/);

  // canvas computeState keeps recommendationKind/rule/answerState and renders recommended=true correctly even if text starts with なし.
  const canvasRoot = repo(null);
  writeJson(canvasRoot, {
    kind: 'spec-relay-questions', version: 1,
    questions: [base({ id: 'R10000', category: 'そのほか', rule: { kind: 'none' }, recommendation: { kind: 'recommended', text: 'なしのまま進める' } })],
  });
  const cs = canvasState(canvasRoot);
  assert.equal(cs.questions[0].id, 'R10000');
  assert.equal(cs.questions[0].recommendationKind, 'recommended');
  assert.deepEqual(cs.questions[0].rule, { kind: 'none' });
  assert.equal(cs.questions[0].answerState, 'open');
  const html = pageHtml(canvasRoot, 'questions');
  assert.match(html, /data-default="recommended"/);
  assert.match(html, /<span class="rec">なしのまま進める<\/span>/);
  assert.match(html, /questions\.json（sync で questions\.md に反映）/);
  const prompt = answersPrompt(canvasRoot, [{ index: 0, heading: cs.questions[0].heading, choice: 'recommended' }]);
  assert.equal(prompt.ok, true);
  assert.match(prompt.prompt, /- R10000（questions\.json の id "R10000"）：推奨どおり（推奨の中身は questions\.json から写す）/);
  assert.match(prompt.prompt, /design\.md と questions\.json は migration\//);
});
