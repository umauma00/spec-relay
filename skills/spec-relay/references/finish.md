> Part of the spec-relay skill. The core rules and the routing to this
> file are in [../SKILL.md](../SKILL.md); this file does not replace
> them. Read it in full before the work it covers.

## 7. Finish

解析を使う場合は `bdd.mjs status --json` の全体の未分類と機能別の不足を確認する。
`required` の未解決は担当に戻し、`warn` の注意は完了報告で人に示す。範囲縮小・解除は人が理由を記録する。
エージェントは設定や対応表を書き換えない。

When `bdd.mjs status` shows every feature done: run every feature on the new
system at once (`run new` without `--feature`), so that a feature built later
did not break an earlier one. Then run `node "<kit>/scripts/bdd.mjs" finish`
(with `--new <the new schema>` when the old system has DDL). It checks the
approvals, every agreement, that one run passed them all, what `gaps` finds,
the differences beyond what the steps check (`compare`) and the database
names, and writes `migration/finish.md`. Give a failure to the task that
holds it and run again.

SQL Server 詳細比較を行うときは `finish` と `accept` の両方に `--schema-old FILE --schema-new FILE` を渡す（調査に「SQL Server詳細比較：必要」とあれば必須）。手順は docs/DATABASE.md を参照する。

差は人と `bdd.mjs compare <ID>` で確認し、意図しないものは直す。
`bdd.mjs decision list <ID> --json` の differenceId を使い、人が認めた差だけを1件ずつ
`bdd.mjs decision import <file>` で記録する。一括承認はできない。
`@変更`・`@元で未確認`・`@推定` の判断と `@手動` の結果・証拠も取り込む。
`run new` の `--build-id` がなければ取込・仕上げ・受入で明示する。
サブエージェントは decision・accept を実行しない。

One checker task then reads the `@変更` and
`@元で未確認` scenarios of all features together for contradictions (two
features deciding the same rule differently) and writes
`migration/.work/finish-check.md`; ask the person
about each one it finds (R questions in migration/questions.md, at once). Show the person finish.md: the `@手動` scenarios are
theirs to check, and the differences left and the decisions are theirs to
confirm.

`finish` の成功後も `manualPending` を確認する。人が最終受入を決めたときだけ
`bdd.mjs accept --reviewer NAME --reason TEXT` を実行する。
元に DDL があれば再び `--new` を渡す。`status --json` で `accepted` が true になったことを確認する。
Suggest a commit.
