> Part of the spec-relay skill. The core rules and the routing to this
> file are in [../SKILL.md](../SKILL.md); this file does not replace
> them. Read it in full before the work it covers.

## 7. Finish

Start when `next:` of every feature in `bdd.mjs status` is `done`,
`新旧の差の判断待ち` or `手動確認・タグ別の判断の記録待ち` (item 4 settles the
last two). In this order; "item" is an item of this list:

1. **Contradictions.** One checker task reads the `@変更` and `@元で未確認`
   scenarios of all features together (two features deciding the same rule
   differently) and writes `migration/.work/finish-check.md`. Put what it
   finds to the person (R questions in migration/questions.md, at once,
   [Asking the person](asking.md) item 6). An answer that changes a scenario
   sends that feature back to step 3 before you go on.
2. **With source analysis** (`migration/analysis/config.json` exists): read
   the unclassified candidates and each feature's gaps in `bdd.mjs status
   --json --out migration/.work/status.json`. What is open under `required`
   goes back to the task that holds it; `warn` is told to the person with the
   finish report. Only the person narrows the scope or lifts a rule, with the
   reason written down.
3. **Every feature in one run.** `run new` without `--feature`, so that a
   feature built later did not break an earlier one. When the person's build
   has a number, add `--build-id <ID>`, and the same one to every command
   below. A `@手動` result cannot be recorded without one: when there is such a
   scenario and no number, agree on a label with the person (a date, a tag).
4. **The person's decisions.** For each feature run
   `node "<kit>/scripts/bdd.mjs" decision list <ID>`. It names the differences
   not approved and what the tags still need. Collect them over all features
   and show them in one numbered list, with your recommendation and
   the compare page (`bdd.mjs compare <ID>`); the person answers them in one
   message, naming each number they do not agree with. Every item is still
   its own decision: never write one for an item you did not show. A `@手動`
   item is never covered by silence or one yes: give no recommendation for it,
   and record it only when the person says passed or failed for that item.
   - A difference: meant (approve) or not (an implementer fixes it, back to item 3).
     One the person already called meant in step 6 is listed apart, as
     「前に意図したものと答えた差」, when it shows as 未承認 again: the new
     system's adapters, paths.json or the tests changed after that answer. One yes covers that list.
   - `@変更`, `@元で未確認`, `@推定`: the person confirms the change, that the
     scenario rests on reading, or the guessed outside answer.
   - `@手動`: what the person saw (`passed` or `failed`), and the file that
     shows it, in the repository.
   Write the answers into one JSON file per feature,
   `migration/.work/<ID>/decisions.json`, and run
   `node "<kit>/scripts/bdd.mjs" decision import <file>` (`--build-id` when
   the run had one). `reviewer` is the person's name, `reason` their words and
   `at` the time they answered. The kinds and their fields are in the kit's
   docs/BDD.md 「差とタグ別の判断を記録する」:

   ```json
   {"schemaVersion": 1, "feature": "ORD", "decisions": [
     {"kind": "difference-approval", "action": "approve", "differenceId": "<from decision list>",
      "reviewer": "佐藤", "reason": "新しい画面では確認画面を省く", "at": "2027-01-15T10:00:00+09:00"},
     {"kind": "unverified-approval", "action": "approve", "scenario": "ORD-007",
      "unavailableReason": "元のバッチを動かせない", "basis": "legacy/batch/close.php:40",
      "reviewer": "佐藤", "reason": "コードどおりでよい", "at": "2027-01-15T10:00:00+09:00"}
   ]}
   ```
5. **`node "<kit>/scripts/bdd.mjs" finish`**, with `--new <the new schema>`
   when the old system has DDL, and `--schema-old FILE --schema-new FILE` when
   the survey says 「SQL Server詳細比較：必要」 (docs/DATABASE.md). It checks the
   approvals, every agreement, that one run passed them all, what `gaps`
   finds, the differences not approved and the database names, and writes
   `migration/finish.md`. Give a failure to the task that holds it; after any
   fix go back to item 3, and after a missing decision to item 4.
6. **Acceptance.** Show the person finish.md. When it still says 手動確認待ち
   (`finish` ends without an error then too), go to item 4. Only when they decide to accept,
   run `node "<kit>/scripts/bdd.mjs" accept --reviewer NAME --reason TEXT` with
   the same `--new`, `--schema-old`, `--schema-new` and `--build-id` as
   `finish`, and see that 「受入」 of `bdd.mjs status` says 受入済み.

Suggest a commit.
