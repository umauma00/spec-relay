# 開発

キット自体を直す人向けの説明です。

## リポジトリの構成

```text
plugin.json                     プラグイン定義（Agent Plugins 1.0）
.github/plugin/marketplace.json マーケットプレイス定義
com.github.copilot/agents/      オーケストレーター・解析担当・照合担当・レビュー担当・実装担当
com.github.copilot/hooks/       実行前に保護されたファイルへの書き込みを拒否するフック（既定は無効）
com.github.copilot/extensions/  canvas（人に聞く質問 Q・D・R と進み具合。SDK に触れるのはここだけ）
skills/spec-relay/SKILL.md      オーケストレーターの手順のコア（共通の決まりと、工程ごとの references/ への振り分け）
skills/spec-relay/references/   工程ごとの手順（0〜7、質問、並行作業、モデル、レビュー、教訓と再開）
scripts/setup.mjs               導入スクリプト（migration/kit.json、ひな形、tests/bdd、npm ci）
scripts/config.mjs              設定（migration/kit.json）の読み取りと既定値、キットの版
scripts/doctor.mjs              最初の環境チェックとサブエージェントの試運転
scripts/bdd.mjs                 init・gaps・review・import・resolution import・decision import/list・accept・agree・reopen・approve・check・compare・ddl・finish・questions migrate/sync・status と、質問・推奨・承認の判定
scripts/bdd-cli.mjs             bdd.mjs のコマンドライン（オプションと振り分け。直接実行したときだけ読む）
scripts/bdd-run.mjs             run old/new（システムと外部の代わりの起動、シナリオの実行、記録）
scripts/util.mjs                スクリプト共通の小物（posix パス、HTML エスケープ、直接実行の判定、環境変数。doctor.mjs は単体で診断するため使わない）
scripts/bdd-model.mjs           feature ファイルの読み取り（Gherkin）、シナリオのハッシュ、テストの固定、判定用の記録の読み取り
scripts/bdd-state.mjs           evaluateFeature による回答・合意・実行結果の判定
scripts/bdd-decisions.mjs       指摘の識別、判断の種類別の検査・履歴管理と現行版への照合
scripts/questions.mjs           進行中の質問（migration/questions.json）の検証・読み込み・questions.md の生成と同期
scripts/bdd-review.mjs          業務レビュー用の単一 HTML（scripts/bdd-review/ の CSS と JS を埋め込む）
scripts/bdd-trail.mjs           実行の記録から、画面の流れ図、gaps（通らない入口・確かめない「ならば」）、新旧の違いを出す
scripts/bdd-compare.mjs         compare の新旧を並べる HTML（最後の画面の画素の比較つき）
scripts/ddl.mjs                 ddl（元の DDL と新しいスキーマのテーブル名・カラム名・カラム数の比較）
scripts/outside.mjs             外部のシステムの代わり（tests/bdd/stubs.json の HTTP と SMTP の受け口、段階1〜4、記録）
scripts/mail.mjs                受けたメールの読み取り（ISO-2022-JP・Shift_JIS、quoted-printable など）
scripts/system.mjs              アドレスの確かめ（本番らしいアドレスの拒否）と、新しいシステムの起動と待ち合わせ
scripts/run.mjs                 コマンドの実行（Windows では PowerShell）、プロセスの後片付け、コマンドの連結の確かめ
scripts/command.mjs             コマンドの見つけ方（npm.cmd などのシムを node で直接起動する）
scripts/hook.mjs                フックの本体
scripts/canvas.mjs              canvas の中身（hearing.md・design.md・questions.md の質問と進み具合のページ、127.0.0.1 のサーバー、答えをチャットへ渡す文）
templates/migration/            移行するリポジトリの migration/ に置く文書のひな形（日本語）
templates/bdd/                  移行するリポジトリの tests/bdd/ に置く、playwright-bdd と Playwright の版を固定したテンプレート（PHP のメールをフォルダーに置く sendmail.cjs も）
tests/                          node:test のテスト。tests/fixtures/bdd-shop は PHP の見本の店（新旧）
tests/evaluation/               比較実験の公開課題と採点器（非公開例はリポジトリ外）
docs/                           利用者向けの説明
```

機能・指摘・判断の ID をファイル名に使うときは `safeName()` を通し、Windows 予約語を拒否して小文字で一意性を確認します。判断は機能ごとの `resolutions.json` に `kind` 付きで記録し、指摘 ID や差の ID はファイル名に使いません。

同じ判断履歴に差の `difference-approval` とタグ別の判断を追記します。タグごとの必須記録は `@変更` が `difference-approval`、`@手動` が `manual-observation`、`@元で未確認` が `unverified-approval`、`@推定` が `estimate-approval` です。`evaluateProject` で自動検査・判断の不足・最終受入を判定し、仕上げ・受入・status・Canvas が共有します。最終受入は `migration/runs/acceptance.json` に封印します。

キットのスクリプトは Node.js の標準モジュールだけを使います。Gherkin の解析器（`@cucumber/gherkin`）は、移行するリポジトリの `tests/bdd/node_modules` から読みます。

## テスト

```powershell
npm ci --prefix templates/bdd --ignore-scripts   # 1回だけ。シナリオのテストが Gherkin の解析器を使う
npm test
npm ci --ignore-scripts   # lint と型チェックの道具（開発専用。キットの実行には要らない）
npm run lint              # Biome（lint のみ。フォーマッタは全面適用が巨大な差分になるため無効）
npm run typecheck         # tsc --noEmit。// @ts-check を付けたファイルだけ（tsconfig.json の files に足していく）
```

- PHP と Playwright で本当に通す試験（見本の店を元と新で動かし、レビューの HTML をブラウザーで答える）は、`SPEC_RELAY_E2E_REAL=1` のときだけ動きます（Windows は Edge、ほかは `SPEC_RELAY_E2E_CHANNEL=chrome`）。CI では Windows と Ubuntu で実行しています。
- CI は lint と型チェック（Ubuntu）、Windows と Ubuntu の Node.js 22.1.0・22・24・26 で `npm test` を実行し、Node.js 16 で doctor が古い版を説明できることも確かめます。静的解析のテストは専用ジョブ（Windows と Ubuntu、Node.js 22・26）で、`templates/analysis` の固定依存を `npm ci` してから `SPEC_RELAY_REQUIRE_INVENTORY=1` で実行します（WASM がなければスキップではなく失敗）。通常の `npm test` ジョブは解析依存なしのままにし、解析なしでもキットが動くことを確かめ続けます。本当に通す試験は、Node.js 22 と、新しく入れる人が `winget install OpenJS.NodeJS.LTS` で入る LTS（今は 26）で動かします。

## 版を上げるとき

- キットの版は `package.json`・`plugin.json`・`.github/plugin/marketplace.json` の3か所と、`README.md` の状態表記（`> **状態：<版>**`）です（テストが一致を確かめます）。利用者に影響する変更は [UPGRADING.md](UPGRADING.md) の先頭に節を足します。
- playwright-bdd や Playwright の版を上げるときは、`templates/bdd/package.json` を変えて、そのフォルダーで `npm install --package-lock-only --ignore-scripts` を実行し、README のライセンスの内訳も確かめ直します（テストが確かめます）。移行中のリポジトリでは、版を変えるとテストの固定が変わり、それまでの実行の記録と合意が「テストが変わった」になります。
