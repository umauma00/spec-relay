# 前の版から更新するとき

キットを更新したら、更新する前に使っていた版の節と、それより上（新しい版）の節をすべて読んでください。

## 0.91.0 から 0.92.0 へ

0.92.0 は、最初のヒアリング（元のシステムを動かせるか、外部のシステム、ログイン、中身を読めないもの）、外部のシステムの代わり（`tests/bdd/stubs.json`）、日時とログインのステップ、仕上げの `bdd.mjs finish` を足した版です。

1. キットの `templates/bdd/support.mjs` を `tests/bdd/support.mjs` に上書きコピーし、`templates/bdd/sendmail.cjs` を `tests/bdd/` にコピーします（導入スクリプトは、あるファイルを上書きしません）。
2. 0.91.0 から更新するときと同じく、`support.mjs` は全機能の共通のテストなので、どの機能も元のシステムでもう一度実行します。合意済みの機能は、元で通れば新しいシステムで実行でき、`check` が変わったファイルを知らせます。
3. 外部のシステムを呼ぶ機能があれば、design.md に「外部とのつながり」の表と「日時の扱い」を書き足し、人が承認し直します（`approve design`）。そのうえで `tests/bdd/stubs.json` を書き、両システムをその受け口に向けます（[BDD.md](BDD.md#外部のシステム)）。`stubs.json` も共通のテストなので、書いた後はどの機能も元で実行し直します。
4. `adapters/` のファイル（`new.mjs` も）は、`outside` や `SPEC_RELAY_OUTSIDE` を使えなくなりました（使うと `run` が止まります）。外部の応答は `tests/bdd/stubs/` かステップに移します。
5. `gaps` は、段階1・2 の依存で応答ファイル・ステップ・別の呼び出しの記録が答えたシナリオにも `@推定` を求めます。また、`@推定` と `@元で未確認` のシナリオに説明（何が推定か・なぜ動かせないか）がないと挙げます。
6. 元のシステムを動かせるかを人に聞き、`setup.mjs --old-system runs|partly|none --apply` で記録します（記録がないと `unknown` として扱い、`approve survey` が止まります）。導入スクリプトが足す `migration/survey/hearing.md` に、ヒアリングの答え（外部のシステム、ログインの方式、中身を読めないもの）を書き、調査を承認し直します。
7. ログインのステップを自分で書いていたら、キットの「前提 「…」としてログインしている」とアダプターの `signIn` に移すことを勧めます（ステップが変わるので、その機能は元で実行し直します）。design.md に「ログインの扱い」を書き足し、設計を承認し直します。

## 0.90.0 から 0.91.0 へ

0.91.0 は、シナリオの実行ごとに通った画面・リクエスト・確認の回数・データの変化を記録し、`gaps`・`compare`・`ddl` とレビューの画面の流れ図を足した版です。記録するのは `tests/bdd/support.mjs` なので、導入済みのリポジトリでは置き換えが要ります（導入スクリプトは、あるファイルを上書きしません）。

1. キットの `templates/bdd/support.mjs` を `tests/bdd/support.mjs` に上書きコピーします。環境チェックは、違うあいだ `bdd-support` と知らせます。
2. `support.mjs` は全機能の共通のテストなので、どの機能も元のシステムでもう一度実行します（`bdd.mjs run old`）。
   - 合意済みの機能は、元で通れば新しいシステムで実行でき、`check` が「合意の後に support.mjs が変わった」と知らせます。人が差分を見て確かめます。
   - 回答を待っている機能は、ページを作り直して聞き直すのが安全です。人が差分を読んで「確かめる内容は減っていない」と判断したときだけ、`agree <ID> --tests-changed-after-review` で合意できます。
3. 新旧のデータを比べるときは、`adapters/old.mjs` と `adapters/new.mjs` に `snapshot()` を足します（[BDD.md](BDD.md)）。`paths.json` には、フォームの送り先やリダイレクト先も含め、変えたパスをすべて書きます。

## 0.34.0 以前から 0.90.0 へ

0.90.0 は、シナリオ中心に作り直した版です。0.34.0 までの進め方（OpenSpec の仕様 → レビュー → 実装）はなくなり、**0.x の移行を 0.90.0 で続けることはできません。** 自動の移し替えもありません。

| 0.34.0 まで | 0.90.0 |
|---|---|
| `openspec/config.yaml` の設定 | `migration/kit.json` |
| 調査・移行先の設計の change と review.md | `migration/survey/`・`plan.md`・`design.md`、`bdd.mjs approve` |
| capability ごとの仕様（spec.md）と人のレビュー | 機能ごとのシナリオ（.feature）、元のシステムでの実行、業務の人のレビュー（1枚の HTML） |
| port、verify.mjs・compare.mjs・e2e.mjs | 同じシナリオを新しいシステムで実行（`bdd.mjs run new`・`check`） |
| render.mjs・canvas・コードガイド | `bdd.mjs review` の HTML（canvas とコードガイドはなくなりました） |
| OpenSpec CLI（リポジトリに固定） | 使いません。playwright-bdd と Playwright を `tests/bdd/` に固定します |

**途中の移行があるとき：** そのリポジトリでは 0.34.0 のキットを使い続けてください。0.34.0 は、キットのリポジトリのコミット `736ecc3` です（`git clone https://github.com/umauma00/spec-relay` のあと `git checkout 736ecc3` で取り出し、そのフォルダーをキットとして使います）。

**新しく始めるとき：**

1. 0.90.0 の導入スクリプトを実行します（`openspec/` はそのまま残り、環境チェックが `openspec-leftover` と知らせます）。
2. 0.x で作った仕様（`openspec/specs/`）は、解析担当が元のコードを読むときの助けとして残しても、消してもかまいません。キットは読みません。
3. ホームフォルダーの OpenSpec のスキルは、ほかのプロジェクトで使っていなければ消してかまいません（`%USERPROFILE%\.agents\skills\openspec-*`）。
