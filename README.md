# spec-relay

コードベースを別のプログラミング言語へ移すための GitHub Copilot 用キットです。AI が元のコードを読んで、業務の例を日本語のシナリオ（Gherkin）に書き、**元のシステムで実際に動かして通します。** 業務の人が1枚の HTML でそのシナリオをレビューし、「このままでよい」と答えたものが仕様です。新しいシステムは、同じシナリオと同じテストのコードが通るまで作ります。

> **状態：0.99.0**（1.0.0 の前の版）。シナリオ中心に作り直した版です。0.34.0 までの OpenSpec を使う進め方はなくなりました（[UPGRADING.md](docs/UPGRADING.md)）。実際の Copilot での通し確認はまだです。

## 流れ

```mermaid
flowchart LR
  S[① 調査] --> D[② 移行先の設計] --> W[③ シナリオを書く] --> O[④ 元のシステムで通す] --> R[⑤ 業務の人がレビュー<br/>1枚の HTML] --> N[⑥ 新しいシステムを作り<br/>同じシナリオで通す] --> F[⑦ 仕上げ]
  O -- 失敗はシナリオの誤り --> W
  R -- 変えたい・分からない --> W
```

| 工程 | やること |
|---|---|
| 1. 調査 | コード全体を読み、業務のまとまり（コンテキスト）、入口（画面・URL・バッチなど）、外部とのつながり、データベース、動きを決める設定（`survey/runtime.md`：セッション、CSRF、キャッシュなど）を一覧にし、機能の計画を作る。コードで分からないことだけを、探したことと推奨・理由・根拠を付けて聞く。人が承認 |
| 2. 移行先の設計 | モジュール構成、規約、新旧の動かし方、データベース（テーブル名・カラム名は元に合わせる）、テスト用のデータベース（キットが専用のものを作る）、画面の見た目、外部システムの扱い。元の動きはそのまま再現し、人にしか決められないことだけを「設計の質問」にまとめて聞く。人が承認 |
| 3. シナリオを書く | 機能ごとに、日本語の Gherkin のシナリオと、その実行のしかた（Playwright）を書く。別の AI（照合担当）が元のコードと突き合わせて抜けを探す |
| 4. 元のシステムで通す | テスト用の元のシステムで全シナリオを実行する。失敗したらシナリオの誤りとして直す |
| 5. レビュー | 画面写真入りの1枚の HTML を業務の人に配り、シナリオごとに「このままでよい・変えたい・使っていない・分からない」で答えてもらう。全部「このままでよい」で合意 |
| 6. 新しいシステム | 合意したシナリオを、同じテストのコードで新しいシステムに流し、全部通るまで作る |
| 7. 仕上げ | 全機能をもう一度新しいシステムで通す |

工程 1・2・7 はプロジェクトで1回、3〜6 は機能ごとに回します。レビュー担当（`spec-relay-reviewer`）は、調査・設計・シナリオ・新しいコード・行き詰まりの要所で、新しいコンテキストから見直します。詳しくは [WORKFLOW.md](docs/WORKFLOW.md)、シナリオの書き方とコマンドは [BDD.md](docs/BDD.md) にあります。

人に聞く質問は、調査のあと（Q）、設計（D）、機能を作る間（R、`migration/questions.md`）の3種類にまとめ、推奨と理由・根拠を付けて一度に聞きます。決まりがある分類では、推奨をキットの「推奨の決まり」から選ぶので、同じ根拠からは同じ推奨になります。Copilot の canvas が使えるときは、canvas の画面で質問にまとめて答え、進み具合を見られます（[CANVAS.md](docs/CANVAS.md)）。

## 必要なもの

主な実行環境は Windows です（macOS・Linux でも動きます）。

| 必要なもの | Windows での入れ方の例 |
|---|---|
| Node.js 22.1 以上（npm を含む） | `winget install OpenJS.NodeJS.LTS` |
| GitHub Copilot：CLI 1.0.109 以降、VS Code 1.143 以降（Copilot ハーネス）、または Copilot app | CLI は `npm install -g @github/copilot` |
| 元のシステムのテスト用の写し（動かせるもの。本番は不可） | 移行するシステムによる |
| playwright-bdd 9.2.1・Playwright 1.66.1 | 入れる必要はありません。導入スクリプトが移行するリポジトリの `tests/bdd/` に固定して入れます。Windows では入っている Edge を使います |

Windows での注意点は [WINDOWS.md](docs/WINDOWS.md) にあります。

## はじめかた

1. **プラグインを入れる。** Copilot CLI では次の2行です。VS Code と Copilot app でも、同じ `umauma00/spec-relay` をマーケットプレイスとして追加して `spec-relay` を入れます。

   ```powershell
   copilot plugin marketplace add umauma00/spec-relay
   copilot plugin install spec-relay@spec-relay-marketplace
   ```

2. **移行したいリポジトリで頼む。** 入口は `spec-relay-orchestrator` エージェント1つです。選んでから、「PHP から Java への移行を始めて」のように頼みます。AI が環境を確かめ、言語とフォルダーを聞いてから導入スクリプトを実行します。
3. **ファイル編集を許可しておく。** 読み書きはサブエージェントが並列で進めます。許可はできるだけ `migration/`・`tests/bdd/`・移行先のフォルダーに絞ってください。

詳しくは [SETUP.md](docs/SETUP.md) にあります。

導入スクリプトの `--language ja|en` は、環境チェック（doctor）の既定の表示言語（doctor に `--lang` を指定したときはそちらが優先）と、`migration/kit.json` に記録される値です。テンプレート、レビューと比較の HTML、canvas、完了報告（`migration/finish.md`）、シナリオ（Gherkin）は現時点では日本語固定で、`en` を選んでも英語にはなりません。

## 守っていること

- **元のコードは書き換えない。** すべてのエージェントにとって読み取り専用です。
- **元のシステムが正しい。** 元のシステムで通らないシナリオは、シナリオかテストの誤りとして直します。確かめる内容を弱めて通すことはしません。
- **仕様を決めるのは業務の人。** 合意は、業務の人の「このままでよい」の回答からだけ記録されます。文面が変わったシナリオは聞き直します。
- **新しいシステムは同じテストで判定する。** 元のシステムで通したテストのコードを、そのまま新しいシステムに流します。レビューの後にテストを変えると、元のシステムとレビューをやり直します。
- **工程を飛ばさない。** 「飛ばして」と頼まれても、AI は元のシステムでの実行とレビューを外しません。
- **人に聞く前に調べる。** コードや設定で分かることは聞きません。質問には探したことと、推奨・理由・根拠を付け、照合担当が別の言葉と場所で探し直してから人に見せます。

確かめる仕組みの詳細は [SAFEGUARDS.md](docs/SAFEGUARDS.md) にあります。

## ドキュメント

| ファイル | 中身 |
|---|---|
| [WORKFLOW.md](docs/WORKFLOW.md) | 流れと設計、置き場所、今後の課題 |
| [BDD.md](docs/BDD.md) | シナリオの書き方、コマンド、レビューの HTML、合意の決まり |
| [CANVAS.md](docs/CANVAS.md) | 質問と進み具合を canvas で見る（任意） |
| [SETUP.md](docs/SETUP.md) | 導入の詳しい手順 |
| [WINDOWS.md](docs/WINDOWS.md) | Windows での準備と注意点 |
| [SAFEGUARDS.md](docs/SAFEGUARDS.md) | 守っていることと、確かめる仕組み |
| [DATABASE.md](docs/DATABASE.md) | データベースの扱いと定義の書き出し方 |
| [TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | 止まったときの対処と、フック（試験中） |
| [UPGRADING.md](docs/UPGRADING.md) | 前の版から更新するとき |
| [DEVELOPMENT.md](docs/DEVELOPMENT.md) | キットの開発（リポジトリの構成とテスト） |

## ライセンス

[MIT License](LICENSE) です。

- キットのスクリプトは、ほかのプロジェクトのコードを同梱していません。
- playwright-bdd（MIT）と Playwright（`@playwright/test`・`playwright`・`playwright-core`、Apache-2.0）は同梱していません。導入スクリプトが npm から移行するリポジトリの `tests/bdd/` に入れます。固定している版と、それが使うパッケージを合わせた 39 個のライセンスは、MIT 33、Apache-2.0 5、BSD-3-Clause 1 です（`templates/bdd/package-lock.json` で 2026-12-18 に確認）。版を上げるときは、この内訳も確かめ直します。
- 構成と考え方は [code-migration-kit-with-github-copilot](https://github.com/umauma00/code-migration-kit-with-github-copilot)（Apache-2.0）を参考にしました。ファイルは写していません。
