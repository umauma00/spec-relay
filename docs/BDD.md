# シナリオの書き方とコマンド

シナリオ、`scripts/bdd.mjs` のコマンド、レビューの HTML、合意の決まりの説明です。工程の全体は [WORKFLOW.md](WORKFLOW.md) にあります。ふだんはオーケストレーター（AI）がこのコマンドを実行するので、手で実行する必要はありません。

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

`tests/bdd/` のうち `adapters/new.mjs` と `paths.json` 以外は、**レビューに出したら固定**です。固定は機能ごとです。機能だけのステップ（`steps/<機能 ID>.mjs` か `steps/<機能 ID>/` の中）は、その機能だけに効きます。ほかのファイル（共通のステップ、`adapters/old.mjs` など）は全機能に効くので、変えるとすべての機能で次のことが起きます。

- レビューの HTML を作った後に変えると、`agree` が止まります。もう一度元のシステムで通し、HTML を作り直して聞き直します。人が変更を読んで「確かめる内容は減っていない」と判断したときだけ、`agree --tests-changed-after-review` で合意でき、変わったファイルが agreed.json に残ります。
- 合意の後に変えると、もう一度元のシステムで通すまで新しいシステムでは実行できず、`check` が変わったファイルを知らせます（弱いテストに変えても通ってしまうため）。
- `adapters/new.mjs` と `paths.json` は新しいシステムに合わせて書くので固定しません。そのかわり `check` が毎回名前を出すので、完了にする前に人が読みます（ここで答えを作れば、ステップは通ってしまいます）。
- ステップ（`steps/`）が `side` や `SPEC_RELAY_SIDE` で新旧を分けていると、`run` が止まります。`tests/bdd/` の中のリンク（ジャンクション）も、指す先を固定できないので止まります。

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
- タグ：`@変更`（新しいシステムでわざと変える。元では実行しない）、`@元で未確認`（元では動かせない。元では実行せず、画面で目立たせる）、`@手動`（人が確かめる。どちらでも実行しない）。機能やルールに付けたタグは、その下のシナリオすべてに付きます。「例」には付けられません（違う扱いの行は別のシナリオにします）。
- ID は大文字と小文字の違いだけでは区別しません（Windows のファイル名で同じになるため）。

ステップは、利用者と同じ見つけ方（`getByRole`・`getByLabel`・`getByText`）で画面を操作します。元と新しいシステムで違うもの（データの入れ方、パス）は `adapters/` と `paths.json` に置き、ステップの中で新旧を分けません。証拠は `evidence.shot(page, '説明')`・`evidence.table(題, 列, 行)`・`evidence.mail({ to, subject, body })`・`evidence.text(題, 本文)` で残します。画面写真を残さなかったシナリオは、最後の画面が自動で残ります。

## コマンド

移行するリポジトリのフォルダーで実行します（PowerShell の例。`<kit>` はキットのフォルダー）。

```powershell
# 導入スクリプト（setup.mjs）が tests/bdd/ と migration/features/ を作り、npm ci まで済ませます
node <kit>/scripts/bdd.mjs approve survey       # 人が調査を承認したことを記録（どの入口もどれかの機能に入っているか確かめる）
node <kit>/scripts/bdd.mjs approve design       # 人が移行先の設計を承認したことを記録

# 元のシステム（必ずテスト用の写し）のアドレスを渡す。起動コマンドがあれば --start で、なければ人が起動しておく
node <kit>/scripts/bdd.mjs run old --base http://localhost:8080 --reset "<テスト DB を戻すコマンド>"
node <kit>/scripts/bdd.mjs review ORD            # migration/review/ORD/review-ORD-<日時>.html
node <kit>/scripts/bdd.mjs import 回答.json 返信メール.txt   # フォルダーを渡すと、中の .json・.txt・.eml をすべて
node <kit>/scripts/bdd.mjs agree ORD
node <kit>/scripts/bdd.mjs run new --base http://localhost:3000 --start "npm run start" --reset "<テスト DB を戻すコマンド>"
node <kit>/scripts/bdd.mjs check ORD
node <kit>/scripts/bdd.mjs status               # 調査・設計の承認と、plan.md の機能ごとの状態と次にやること
node <kit>/scripts/bdd.mjs reopen ORD            # 人が決めたときだけ：合意を退けて（agreed-<日時>.json に残す）やり直す
```

- `run` は Playwright を1並列・再試行なしで動かします。`--reset` のコマンドは、シナリオごとに実行の前に、移行するリポジトリのフォルダーで動きます（Windows では PowerShell）。`--feature ID` で機能を絞れます。この PC 以外のアドレスは拒否します（人がテスト用と言ったものだけ、`--allow-host` で明示して通します）。失敗したときは `--start` の出力の末尾を `migration/.work/<old|new>-system.log` に残します。
- 元のシステムで失敗したら、**誤っているのはシナリオかステップです。** 元のシステムは直しません。
- `review` は、元のシステムで実行するシナリオがすべて、今の文面と今の `tests/bdd/` のまま通っていないと作りません（`--draft` で下書きとして作れます）。
- `run new` は、合意がなく、合意の後にシナリオが変わり、または元のシステムでの最後の実行の後に `tests/bdd/` が変わっていると止まります。

## レビューの HTML

1つの HTML ファイルに、画面写真も含めてすべて入っています。外のサーバーや CDN は読みません。

- 配るときは共有フォルダーか Teams を使います。メールは .html の添付を落とすことがあります。1ページは 40 シナリオ程度までにしてください（超えると `review` が知らせます）。
- 回答者は、ファイルを保存してから Edge か Chrome で開き、シナリオごとに「このままでよい」「変えたい」「使っていない」「分からない」から選び、必要ならコメントを書きます。回答はそのブラウザーに自動で保存され、閉じても続きから答えられます。
- 最後に「回答を書き出す」で JSON を保存して返送します。ファイルを送れないときは「回答をコピー」でメール本文に貼ります。本文の最後の取り込み用ブロックは、引用（`>`）や改行、HTML メールの書式、quoted-printable が入っても取り込め、途中が変わっていれば `import` が止まります。Outlook の .msg ファイルは読めないので、メールの本文を .txt に貼って取り込みます。
- 2回目からは、「このままでよい」と答え済みのシナリオは折りたたまれ、前回から変わったシナリオには「変更あり」と、前と今の行が出ます。

## 合意の決まり

- 各シナリオに、今の文面への「このままでよい」が1人以上あり、ほかの答え（各回答者の最新）がないこと。
- 元のシステムで実行するシナリオは、今の文面のまま元のシステムで通っていること。
- 文面が変わったシナリオは、前の回答が数えられず、もう一度聞きます。文面には、シナリオの名前・説明・タグ・手順・例の表のほか、属するルールの名前と説明、機能とルールのタグ、背景の手順が入ります（機能の説明は入りません）。
- 回答した HTML を作った後に `tests/bdd/` が変わっていないこと（上の「置き場所」）。
- 同じ人の回答は、書き出した時刻が新しいものだけが数えられます。名前の書き方が変わると別の人として扱うので、前の回答が残ります。

## キットのテスト

`npm test` の前に、テンプレートの依存を1回入れます（`npm ci --prefix templates/bdd --ignore-scripts`）。PHP と Playwright で本当に通す試験は `SPEC_RELAY_E2E_REAL=1` のときだけ動きます（`tests/bdd.test.mjs` の最後。見本の店は `tests/fixtures/bdd-shop/`）。
