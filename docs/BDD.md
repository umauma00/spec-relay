# シナリオ中心の進め方（作り直しの1本目）

> **状態：試作。** 今の工程（OpenSpec の仕様 → レビュー → 実装）はそのまま動きます。ここに書くのは、作り直しの1本目として足した `scripts/bdd.mjs` だけです。1つの機能を「シナリオを書く → 元のシステムで動かす → 業務の人がレビュー → 合意 → 新しいシステムで同じシナリオを動かす」まで通せます。図解・漏れ探し・新旧の DB や送信の差分・外部システムのモック・時刻・仕上げはまだありません（2本目以降）。SKILL とエージェントもまだこの進め方を知らないので、今は人か AI に、このページのコマンドを直接実行してもらいます。

考え方は1つです。**元のシステムを実際に動かして通ったシナリオを、業務の人がレビューして「このままでよい」と答えたら、それが仕様です。** 新しいシステムは、同じシナリオと同じテストのコードで判定します。

```mermaid
flowchart LR
  W[シナリオを書く<br/>日本語の Gherkin] --> O[元のシステムで実行<br/>run old] --> R[レビューの HTML<br/>review] --> A[回答の取り込み<br/>import] --> G[合意<br/>agree] --> N[新しいシステムで実行<br/>run new] --> C[完了の判定<br/>check]
  A -- 変えたい・分からない --> W
  O -- 失敗はシナリオか手順の誤り --> W
```

## 置き場所

| 場所 | 中身 | だれが書くか |
|---|---|---|
| `migration/features/<コンテキスト>/<機能>/<機能>.feature` | 日本語の Gherkin（`# language: ja`）。1つのフォルダーに1ファイル | 解析する AI。レビューで直す |
| `tests/bdd/steps/*.mjs` | シナリオの文1つずつの実行のしかた（playwright-bdd のステップ定義） | 解析する AI |
| `tests/bdd/adapters/old.mjs` | 元のシステムにだけ要るもの（テストデータの入れ方、保存された行の読み方） | 解析する AI |
| `tests/bdd/adapters/new.mjs`・`tests/bdd/paths.json` | 新しいシステムでの同じ名前の関数、わざと変えた画面のパス | 新しいシステムの実装担当 |
| `tests/bdd/support.mjs`・`playwright.config.mjs`・`package*.json` | キットのテンプレート。変えない | キット |
| `migration/runs/old/<機能 ID>.json`・`migration/runs/new/…` | 実行の結果と証拠（画面写真・行・メール） | `bdd.mjs run` |
| `migration/review/<機能 ID>/` | レビューの HTML、取り込んだ回答（`answers/`）、合意（`agreed.json`） | `bdd.mjs review`・`import`・`agree` |

`tests/bdd/` のうち `adapters/new.mjs` と `paths.json` 以外は、**合意したら固定**です。合意の後に変えると、もう一度元のシステムで通すまで新しいシステムでは実行できません（弱いテストに変えても通ってしまうため）。

## シナリオの書き方

```gherkin
# language: ja
@id:ORD
機能: 注文を確定する
  会員がカートの中身を確かめて注文を確定する。

  ルール: 合計が 5,000 円以上なら送料は無料

    # 元: src/Order/Shipping.php:42
    @id:ORD-001
    シナリオテンプレート: 合計金額で送料が決まる
      前提 カートに単価 <単価> 円の「コピー用紙」が 1 個入っている
      もし 注文確認へ進む
      ならば 送料は <送料> と表示される

      例:
        | 単価  | 送料  |
        | 4,999 | 500円 |
        | 5,000 | 0円   |
```

- 機能とシナリオには、それぞれ重ならない `@id:` を付けます。回答と合意はこの ID で結び付きます。
- 「ルール」は業務の決まりです。レビューの画面では、決まりごとにシナリオがまとまります。
- 境目の値（4,999 と 5,000 など）は「シナリオテンプレート」と「例」で並べます。画面では条件と結果の表になり、行ごとに確認済みかが出ます。
- シナリオの上の `# 元:` などのコメントは、`--dev` を付けたときだけ画面に出ます。
- タグ：`@変更`（新しいシステムでわざと変える。元では実行しない）、`@元で未確認`（元では動かせない。元では実行せず、画面で目立たせる）、`@手動`（人が確かめる。どちらでも実行しない）。

ステップは、利用者と同じ見つけ方（`getByRole`・`getByLabel`・`getByText`）で画面を操作します。元と新しいシステムで違うもの（データの入れ方、パス）は `adapters/` と `paths.json` に置き、ステップの中で新旧を分けません。証拠は `evidence.shot(page, '説明')`・`evidence.table(題, 列, 行)`・`evidence.mail({ to, subject, body })`・`evidence.text(題, 本文)` で残します。画面写真を残さなかったシナリオは、最後の画面が自動で残ります。

## コマンド

移行するリポジトリのフォルダーで実行します（PowerShell の例。`<kit>` はキットのフォルダー）。

```powershell
node <kit>/scripts/bdd.mjs init                 # tests/bdd/ と migration/features/ を作る
cd tests/bdd; npm ci; cd ../..                  # 固定した playwright-bdd と Playwright を入れる（1回だけ）

# 元のシステム（必ずテスト用の写し）を起動しておき、そのアドレスを渡す
node <kit>/scripts/bdd.mjs run old --base http://localhost:8080 --reset "<テスト DB を戻すコマンド>"
node <kit>/scripts/bdd.mjs review ORD            # migration/review/ORD/review-ORD-<日時>.html
node <kit>/scripts/bdd.mjs import 回答.json 返信メール.txt
node <kit>/scripts/bdd.mjs agree ORD
node <kit>/scripts/bdd.mjs run new --base http://localhost:3000 --start "npm run start" --reset "<テスト DB を戻すコマンド>"
node <kit>/scripts/bdd.mjs check ORD
node <kit>/scripts/bdd.mjs status
```

- `run` は Playwright を1並列・再試行なしで動かします。`--reset` のコマンドは、シナリオごとに実行の前に、移行するリポジトリのフォルダーで動きます（Windows では PowerShell）。`--feature ID` で機能を絞れます。本番らしいアドレスは拒否します（`--allow-host` で明示したときだけ通します）。
- 元のシステムで失敗したら、**誤っているのはシナリオかステップです。** 元のシステムは直しません。
- `review` は、元のシステムで実行するシナリオがすべて、今の文面のまま通っていないと作りません（`--draft` で下書きとして作れます）。
- `run new` は、合意がなく、合意の後にシナリオが変わり、または元のシステムでの最後の実行の後に `tests/bdd/` が変わっていると止まります。

## レビューの HTML

1つの HTML ファイルに、画面写真も含めてすべて入っています。外のサーバーや CDN は読みません。

- 配るときは共有フォルダーか Teams を使います。メールは .html の添付を落とすことがあります。1ページは 40 シナリオ程度までにしてください（超えると `review` が知らせます）。
- 回答者は、ファイルを保存してから Edge か Chrome で開き、シナリオごとに「このままでよい」「変えたい」「使っていない」「分からない」から選び、必要ならコメントを書きます。回答はそのブラウザーに自動で保存され、閉じても続きから答えられます。
- 最後に「回答を書き出す」で JSON を保存して返送します。ファイルを送れないときは「回答をコピー」でメール本文に貼ります。本文の最後の取り込み用ブロックは、引用（`>`）や改行が入っても取り込め、途中が変わっていれば `import` が止まります。
- 2回目からは、「このままでよい」と答え済みのシナリオは折りたたまれ、前回から変わったシナリオには「変更あり」と、前と今の行が出ます。

## 合意の決まり

- 各シナリオに、今の文面への「このままでよい」が1人以上あり、ほかの答え（各回答者の最新）がないこと。
- 元のシステムで実行するシナリオは、今の文面のまま元のシステムで通っていること。
- 文面が変わったシナリオは、前の回答が数えられず、もう一度聞きます。

## キットのテスト

`npm test` の前に、テンプレートの依存を1回入れます（`npm ci --prefix templates/bdd --ignore-scripts`）。PHP と Playwright で本当に通す試験は `SPEC_RELAY_E2E_REAL=1` のときだけ動きます（`tests/bdd.test.mjs` の最後。見本の店は `tests/fixtures/bdd-shop/`）。
