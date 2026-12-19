# 導入の詳しい手順

[README](../README.md) の「はじめかた」の詳細です。Windows での注意点は [WINDOWS.md](WINDOWS.md) にあります。

## アプリごとの注意

- **主な対象は VS Code と Copilot app** です。Copilot CLI でも同じように動きます（canvas は CLI ではまだ試験段階です。canvas は任意で、チャットとファイルだけでも進められます）。
- **VS Code** は Copilot ハーネス（1.143 から既定）で使ってください。
- **Copilot CLI** は 1.0.109 以降を勧めます。並列に動くサブエージェントの許可確認の修正が 1.0.106 から 1.0.109 に入っています。
- **ファイル編集の許可**：解析担当・照合担当・レビュー担当・実装担当は自分のファイルを書きます。最初の並列作業の前にファイル編集をセッション中は許可しておくと、サブエージェントが許可待ちで止まりません。許可はできるだけ `migration/`・`tests/bdd/`・移行先のフォルダーに絞ってください。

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
| サブエージェント | 導入のあとに1回、解析・照合・レビュー・実装担当を、設定したモデルと effort で同時に起動して、それぞれファイルを1つ書かせる試運転（`--trial`・`--trial-check`）。モデルか effort を変えると、もう一度試運転します | FAIL |

終了コードは、0 なら始められる（WARN が残ることはある）、1 なら FAIL を直してからです。試運転の結果は PC とアプリごとに `migration/.local/trial.json`（git では無視）に残ります。

## 移行するリポジトリを準備する

移行したいリポジトリを開いて `spec-relay-orchestrator` を選び、「PHP から Java への移行を始めて」のように頼みます。AI が言語とフォルダーを聞いたうえで、次の導入スクリプトを実行します（手で実行してもかまいません）。

```powershell
node "C:\path\to\spec-relay\scripts\setup.mjs" --target . --source-language "PHP" --target-language "Java" --source-root "legacy" --target-root "app" --language ja
```

- これは確認だけで、何も書き換えません。内容を見てから、同じコマンドの最後に `--apply` を付けて反映します。
- もう一度実行すると、足りないファイルだけを足し、コマンドで渡した設定だけを `migration/kit.json` に上書きします。置いてあるファイルは上書きしません。`tests/bdd` に package-lock.json どおりの道具が入っていれば、`npm ci` もやり直しません。
- `--skip-install` を付けると、`tests/bdd` での `npm ci` を飛ばします（あとで自分で実行します）。

| オプション | 中身 | 既定 |
|---|---|---|
| `--language en` | 環境チェック（doctor）の既定の表示言語（doctor の `--lang` 指定時はそちらを優先）と、`migration/kit.json` に記録する値。テンプレート・レビューと比較の HTML・canvas・完了報告（`migration/finish.md`）・シナリオ（Gherkin）は現時点では日本語固定 | `ja` |
| `--parallel 16` | 同時に動かすサブエージェントの数（1〜32） | 4 |
| `--subagent-model "<モデル>"` | すべてのサブエージェントのモデル | `session`（下を参照） |
| `--reviewer-model "<モデル>"` など | 役割ごとのモデル（`--analyst-model`・`--checker-model`・`--implementer-model` も） | `--subagent-model` と同じ |
| `--subagent-effort high` | すべてのサブエージェントの effort（推論の深さ。`none`・`minimal`・`low`・`medium`・`high`・`xhigh`・`max`・`session`） | `session`。レビュー担当だけ `high` |
| `--reviewer-effort max` など | 役割ごとの effort | `--subagent-effort` と同じ |
| `--hooks on` | フック（[TROUBLESHOOTING.md](TROUBLESHOOTING.md#フック試験中既定は無効)） | off |

### サブエージェントのモデルと effort

オーケストレーターのモデルは、Copilot の画面（モデルの選択）で選びます。サブエージェントのモデルと effort は、役割ごとに `migration/kit.json` に入り、オーケストレーターが呼び出すたびに指定します。

| 役割 | 仕事 | おすすめ |
|---|---|---|
| 解析担当 `analyst` | 元のコードを読んで調査・シナリオを書く | `session` |
| 照合担当 `checker` | シナリオを元のコードと突き合わせる | 別系統のモデル、`high` |
| レビュー担当 `reviewer` | 要所で、出来上がったものを新しい目で見直す（[WORKFLOW.md](WORKFLOW.md#レビュー担当の要所)） | 別系統のモデル、`high` 以上 |
| 実装担当 `implementer` | 新しいシステムを作る | `session` |

- **モデルの名前**は、Copilot のモデルの一覧に出る ID です（Copilot CLI では `/model` に出るもの）。契約で使えないモデルや名前の誤りは、エラーにならずセッションのモデルで動くことがあります（Copilot CLI のリファレンス）。試運転のあと、オーケストレーターが各サブエージェントの実際のモデル（Copilot CLI ではその行と `/tasks` に出ます）を確かめて知らせます。
- **`session`** は「キットからは指定しない」という意味です。Copilot CLI では Copilot 側の設定（`/subagents` でエージェントごとに選んだモデル）が使われ、それもなければオーケストレーターと同じモデルになります。VS Code と Copilot app では、オーケストレーターと同じモデルです。キットが指定した値は `/subagents` より優先されます（Copilot CLI のリファレンスの順番：呼び出しごとの指定 → `/subagents` → エージェント定義 → セッション）。
- **別系統のモデル**（オーケストレーターが GPT なら Claude、など）にすると、同じ思い込みで見落とすことが減ります。Copilot CLI の組み込みのレビュー役 rubber duck と同じ考え方です。
- **オーケストレーターのモデルが Auto**（自動選択）のときは、サブエージェントも Auto が選んだモデルで動きます（Copilot CLI のリファレンス：Auto のときサブエージェントは、エージェントの設定に関係なくセッションのモデルを受け継ぐ）。役割ごとにモデルを決めたいときは、オーケストレーターも特定のモデルにしてください。
- **使っている途中で変える**ときは、オーケストレーターに「レビュー担当を claude-opus-5.5 の max にして」のように頼みます。導入スクリプトを `--reviewer-model "claude-opus-5.5" --reviewer-effort max` で実行し直し、ほかの設定はそのまま残ります。そのあと試運転をもう一度します。
- effort に対応していないモデルは、そのモデルの既定の effort で動きます。
- **VS Code（Copilot ハーネス）と Copilot app** では、呼び出しごとのモデルと effort の指定は公式の文書に書かれていません（2026-12-18 時点。VS Code の文書がサブエージェントのモデルとして挙げるのは、エージェントの定義ファイルの `model`。キットのエージェントはプラグインの中にあり、更新で上書きされるので、そこには書きません）。指定が無視されたら、オーケストレーターと同じモデルで動きます。サブエージェントの表示に出るモデルで確かめてください。旧来の Local ハーネスは、オーケストレーターより高い料金帯のモデルを断ります。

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
