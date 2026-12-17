# 開発

キット自体を直す人向けの説明です。

## リポジトリの構成

```text
plugin.json                     プラグイン定義（Agent Plugins 1.0）
.github/plugin/marketplace.json マーケットプレイス定義
com.github.copilot/agents/      オーケストレーター・解析担当・照合担当・実装担当
com.github.copilot/hooks/       実行前に保護されたファイルへの書き込みを拒否するフック（既定は無効）
skills/spec-relay/SKILL.md      オーケストレーターの手順
scripts/setup.mjs               導入スクリプト（migration/kit.json、ひな形、tests/bdd、npm ci）
scripts/config.mjs              設定（migration/kit.json）の読み取りと既定値、キットの版
scripts/doctor.mjs              最初の環境チェックとサブエージェントの試運転
scripts/bdd.mjs                 init・run old/new・review・import・agree・reopen・approve・check・status
scripts/bdd-model.mjs           feature ファイルの読み取り（Gherkin）、シナリオのハッシュ、テストの固定、回答と合意の判定
scripts/bdd-review.mjs          業務レビュー用の単一 HTML（scripts/bdd-review/ の CSS と JS を埋め込む）
scripts/system.mjs              アドレスの確かめ（本番らしいアドレスの拒否）と、新しいシステムの起動と待ち合わせ
scripts/run.mjs                 コマンドの実行（Windows では PowerShell）、プロセスの後片付け、コマンドの連結の確かめ
scripts/command.mjs             コマンドの見つけ方（npm.cmd などのシムを node で直接起動する）
scripts/hook.mjs                フックの本体
templates/migration/            移行するリポジトリの migration/ に置く文書のひな形（日本語）
templates/bdd/                  移行するリポジトリの tests/bdd/ に置く、playwright-bdd と Playwright の版を固定したテンプレート
tests/                          node:test のテスト。tests/fixtures/bdd-shop は PHP の見本の店（新旧）
docs/                           利用者向けの説明
```

キットのスクリプトは Node.js の標準モジュールだけを使います。Gherkin の解析器（`@cucumber/gherkin`）は、移行するリポジトリの `tests/bdd/node_modules` から読みます。

## テスト

```powershell
npm ci --prefix templates/bdd --ignore-scripts   # 1回だけ。シナリオのテストが Gherkin の解析器を使う
npm test
```

- PHP と Playwright で本当に通す試験（見本の店を元と新で動かし、レビューの HTML をブラウザーで答える）は、`SPEC_RELAY_E2E_REAL=1` のときだけ動きます（Windows は Edge、ほかは `SPEC_RELAY_E2E_CHANNEL=chrome`）。CI では Windows と Ubuntu で実行しています。
- CI は Windows と Ubuntu の Node.js 22・24 で `npm test` を実行し、Node.js 16 で doctor が古い版を説明できることも確かめます。

## 版を上げるとき

- キットの版は `package.json`・`plugin.json`・`.github/plugin/marketplace.json` の3か所です（テストが一致を確かめます）。利用者に影響する変更は [UPGRADING.md](UPGRADING.md) の先頭に節を足します。
- playwright-bdd や Playwright の版を上げるときは、`templates/bdd/package.json` を変えて、そのフォルダーで `npm install --package-lock-only --ignore-scripts` を実行し、README のライセンスの内訳も確かめ直します（テストが確かめます）。移行中のリポジトリでは、版を変えるとテストの固定が変わり、それまでの実行の記録と合意が「テストが変わった」になります。
