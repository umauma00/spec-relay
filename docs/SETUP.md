# 導入の詳しい手順

[README](../README.md) の「はじめかた」の詳細です。Windows での注意点は [WINDOWS.md](WINDOWS.md) にあります。

## アプリごとの注意

- **VS Code** は Copilot ハーネス（1.143 から既定）で使ってください。
- **Copilot CLI** は 1.0.109 以降を勧めます。並列に動くサブエージェントの許可確認の修正が 1.0.106 から 1.0.109 に入っています。
- **ファイル編集の許可**：解析担当・照合担当・実装担当は自分のファイルを書きます。最初の並列作業の前にファイル編集をセッション中は許可しておくと、サブエージェントが許可待ちで止まりません。許可はできるだけ `migration/`・`tests/bdd/`・移行先のフォルダーに絞ってください。

  | アプリ | 許可の選び方（2026-11-29 時点の公式情報） |
  |---|---|
  | VS Code | Manual・Assisted・Allow all。`chat.tools.edits.autoApprove` で、ファイルパターンごとに承認の要否を決められます（例：`{"**/*": false, "migration/**": true, "tests/bdd/**": true, "<移行先のフォルダー>/**": true}`）。Copilot ハーネスでこの設定が効くかは未確認です |
  | Copilot app | Ask every time・Assisted・Approve all の3つだけで、フォルダーを絞る指定はありません |
  | Copilot CLI | パスを絞った許可ができます（例：`copilot --allow-tool 'write(migration/**)' --allow-tool 'write(tests/bdd/**)' --allow-tool 'write(<移行先のフォルダー>/**)'`） |

## プラグインとして入れる

```powershell
copilot plugin marketplace add umauma00/spec-relay
copilot plugin install spec-relay@spec-relay-marketplace
```

VS Code と Copilot app でも、同じ登録元（`umauma00/spec-relay`）をマーケットプレイスとして追加して `spec-relay` を入れます。

## 最初に環境を確かめる

オーケストレーターは毎回のセッションの最初に `scripts/doctor.mjs` で環境を確かめ、足りないものと直し方を知らせます。`FAIL` があるうちは始めません。手で実行することもできます（何も書き換えません）。

```powershell
node "C:\path\to\spec-relay\scripts\doctor.mjs" --target . --client cli
```

| 対象 | 確かめること | 足りないとき |
|---|---|---|
| Node.js | 22.1 以上（古い Node.js でも、このメッセージは出ます） | FAIL |
| キット | スクリプト・エージェント・テンプレートがそろっているか | FAIL |
| シナリオの道具 | 導入前は npm があるか。導入後は `tests/bdd` に playwright-bdd と Playwright が入っているか、git が `node_modules` を管理していないか | FAIL |
| PowerShell | 実行ポリシーで `npm` が止まるか（`npm.cmd` を案内） | INFO |
| Copilot のアプリ | Copilot CLI 1.0.109 以上、VS Code 1.143 以上 | WARN |
| git | git があるか、リポジトリの一番上か、「所有者が違う」で拒否されていないか、長いパス | WARN |
| フォルダー | 書き込めるか、同期フォルダーやネットワーク上のフォルダーでないか | FAIL・WARN |
| 導入済みのリポジトリ | 新しい版のキットで導入されていないか、元のフォルダーがあるか、移行先の言語のビルド道具（JDK・Python・.NET SDK など） | FAIL・WARN |
| サブエージェント | 導入のあとに1回、解析・照合・実装担当を同時に起動して、それぞれファイルを1つ書かせる試運転（`--trial`・`--trial-check`） | FAIL |

終了コードは、0 なら始められる（WARN が残ることはある）、1 なら FAIL を直してからです。試運転の結果は PC とアプリごとに `migration/.local/trial.json`（git では無視）に残ります。

## 移行するリポジトリを準備する

移行したいリポジトリを開いて `spec-relay-orchestrator` を選び、「PHP から Java への移行を始めて」のように頼みます。AI が言語とフォルダーを聞いたうえで、次の導入スクリプトを実行します（手で実行してもかまいません）。

```powershell
node "C:\path\to\spec-relay\scripts\setup.mjs" --target . --source-language "PHP" --target-language "Java" --source-root "legacy" --target-root "app" --language ja
```

- これは確認だけで、何も書き換えません。内容を見てから、同じコマンドの最後に `--apply` を付けて反映します。
- もう一度実行すると、足りないファイルだけを足し、コマンドで渡した設定だけを `migration/kit.json` に上書きします。置いてあるファイルは上書きしません。
- `--skip-install` を付けると、`tests/bdd` での `npm ci` を飛ばします（あとで自分で実行します）。

| オプション | 中身 | 既定 |
|---|---|---|
| `--parallel 16` | 同時に動かすサブエージェントの数（1〜32） | 4 |
| `--subagent-model "<モデル>"` | サブエージェントのモデル | `session`（オーケストレーターと同じ） |
| `--checker-model "<モデル>"` など | 役割ごとのモデル（`--analyst-model`・`--implementer-model` も） | `--subagent-model` と同じ |
| `--hooks on` | フック（[TROUBLESHOOTING.md](TROUBLESHOOTING.md#フック試験中既定は無効)） | off |

同時実行数の上限は Copilot の契約で違います（Copilot CLI のリファレンスでは Free 2、Pro・Pro+ 4、Max 8、Business 16、Enterprise と従量課金 32）。契約の上限にすると待ちが減り、同じ作業を同時に動かすだけなので AI Credits はほぼ変わりません。

導入で置かれるもの：

| 場所 | 中身 |
|---|---|
| `migration/kit.json` | 設定（コミットします） |
| `migration/plan.md`・`design.md`・`survey/*.md` | 埋めていく文書のひな形 |
| `migration/features/` | シナリオの置き場所 |
| `migration/.gitignore` | 作業中のファイル（`.work/`・`.local/`）を git の対象外に |
| `tests/bdd/` | playwright-bdd と Playwright の版を固定した package.json と package-lock.json、設定、`support.mjs`、`adapters/`、`steps/`（コミットします。`npm ci` で入る `node_modules/` は対象外） |

- `tests/bdd/` の package.json と package-lock.json は、Dependabot や Renovate などの依存関係の自動更新の対象から外してください。版を変えると、それまでの実行の記録と合意がすべて「テストが変わった」になります。
