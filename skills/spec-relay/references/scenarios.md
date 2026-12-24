> Part of the spec-relay skill. The core rules and the routing to this
> file are in [../SKILL.md](../SKILL.md); this file does not replace
> them. Read it in full before the work it covers.

## 3. Write the scenarios of a feature

解析を使う場合は、入口ごとに通常・例外・境界を選ぶ。例を書いたら人に対応表の記入を依頼し、
オーケストレーターが `bdd.mjs inventory check <ID> --json` を実行する。照合担当には旧コードを
独立に読んでもらい、対応表・照合結果と突き合わせる。境界値の選び方は docs/INVENTORY.md に従う。
未記載の例と結果ステップの不足を先に直し、旧側と新側の実行後にも照合する。質問はコードや実行から
決められない業務判断に絞り、現行動作・推奨・影響・該当例を添える。

更新の例では、同じ注文を 2 回送る、保存途中で失敗する、締切直前・直後、別ユーザーが先に承認する場合を検討する。
ストアド・トリガーの影響も含めて処理前後の注文・在庫・監査履歴・外部送信の件数と業務キーを観測し、
「必ず 1 件」などと決めつけず旧側の期待値と照合する。詳しくは docs/DATABASE.md を参照する。

For the next feature `bdd.mjs status` shows with "write the scenarios":

1. **Analyst task.** Give it the plan.md row (ID, name, context, entry
   points), the survey files (hearing.md among them), kit.json's
   `oldSystem`, design.md, lessons.md, the files to read for reuse
   (`tests/bdd/support.mjs`, `tests/bdd/steps/common.mjs`,
   `tests/bdd/adapters/old.mjs`, `tests/bdd/stubs.json`) and the kit's
   `<kit>/docs/BDD.md`, and these paths to write:
   `migration/features/<context>/<feature>/<feature>.feature`,
   `tests/bdd/steps/<ID>.mjs`, `tests/bdd/adapters/old/<ID>.mjs`,
   `tests/bdd/stubs/<name>/<ID>.json` for each level 3 or 4 dependency the
   feature calls, and, for the first feature only, the shared
   `tests/bdd/adapters/old.mjs` and `tests/bdd/steps/common.mjs`: that task
   settles there what every feature will need (`signIn`, `setNow`, and
   `snapshot()` when design.md says how to read the data), since a change
   after the first review sends every feature back; a later feature that is
   the first to need `signIn` or `setNow` writes it in its own
   `adapters/old/<ID>.mjs`
   ([Working in parallel](parallel.md)). It reads the code behind every entry point and writes:
   - the feature in Japanese Gherkin, first tag `@id:<ID>`, one `ルール` per
     business rule, scenarios with their own `@id:<ID>-NNN`, boundary values
     as a `シナリオテンプレート` with `例` (4,999 and 5,000), a `# 元: path:line`
     comment above each scenario, with the lines it covers, the
     `if` lines and the writes included (`old/a.php:5-10、20、old/lib.php:shipping()`),
     never a whole file;
   - the steps, finding elements as a user does (`getByRole`, `getByLabel`,
     `getByText`), every ならば step checking with the `expect` of `../support.mjs` (the kit counts its calls), evidence with
     `evidence.shot` and friends, never branching on the side;
   - `adapters/old/<ID>.mjs`: how this feature's test data gets in and how its
     steps read what the system stored, as `export default { ... }`;
   - `@元で未確認` only where the old system cannot run that scenario (state
     it in the scenario's description), `@手動` only where no automatic
     check is possible;
   - for what the system sends outside: the replies of level 3 and 4
     dependencies in `tests/bdd/stubs/<name>/<ID>.json`, `@推定` on scenarios
     that get level 3 replies, and 結果 steps that check what was sent with
     `outside.calls(name)` and `outside.mails(name)` of `../support.mjs`;
   - for signing in: the kit's step 「前提 「営業担当」としてログインしている」
     and `signIn` in the shared adapter as design.md ログインの扱い says;
   - `@推定` where an expected result rests on what cannot be read (an
     outside API's logic, a library without source), and a description under
     every `@推定` and `@元で未確認` scenario saying what was guessed or why
     it cannot run;
   - for behavior that depends on the date: the kit's step
     「前提 今日は 2026年12月29日 である」 (or 現在は … 23:59 である) and
     `setNow(date)` in the shared adapter as design.md 日時の扱い says;
   - when design.md says how to read the data (a test database), `snapshot()`
     in the shared adapter: an async function returning `{ table: [rows] }` of
     every table survey/database.md says the entry points write, all features'
     and not only this one's, with only the columns both systems must keep the
     same (no times, no generated numbers). The kit calls it after the reset
     and after each scenario and records what changed, so that the new system
     can be compared on data the steps do not check. A table found later goes
     in a `snapshot()` of that feature's `adapters/old/<ID>.mjs`, which the kit
     adds to the shared one;
   - in its report: the questions only the business side can answer, and the
     behaviors it saw but could not turn into scenarios.
2. **Checker and reviewer tasks**, at the same time. Give the checker the
   feature folder, the step file, the adapter files and the entry points, never the analyst's
   report or lessons.md. It writes `migration/.work/<ID>/check.md`: branches
   and rules of the code with no scenario, scenarios the code does not
   support, steps that check nothing. With source analysis, run
   `bdd.mjs inventory check <ID> --json` first, mapping file or not, and name
   its result file (`migration/.work/analysis/coverage/<ID>.json`) in the
   task: its `references` lists the conditions and writes no scenario's
   `# 元:` names, and the comments that point nowhere. Run it again before
   the recheck below. Give the reviewer the feature folder,
   the step file, glossary.md and lessons.md for the scenario review
   (`migration/.work/<ID>/review-scenarios.md`). Give the findings of both
   to one analyst fix task, then have each recheck what changed (the
   reviewer once, `review-scenarios-2.md`). After two checker rounds on the
   same finding, put it to the person.
