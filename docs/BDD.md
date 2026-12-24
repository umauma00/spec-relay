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
| `tests/bdd/adapters/old.mjs` | 元のシステムにだけ要るもののうち、全機能で使うもの（ログイン `signIn`、日時 `setNow`、データの読み方 `snapshot`） | 解析する AI |
| `tests/bdd/adapters/old/<機能 ID>.mjs` | 同じく、その機能だけで使うもの（その機能のテストデータの入れ方、保存された行の読み方） | 解析する AI |
| `tests/bdd/adapters/new.mjs`・`adapters/new/<機能 ID>.mjs`・`tests/bdd/paths.json` | 新しいシステムでの同じ名前の関数、わざと変えた画面のパス | 新しいシステムの実装担当 |
| `tests/bdd/stubs.json`・`tests/bdd/stubs/<名前>/` | 外部のシステムの一覧と、その応答（下の「外部のシステム」） | 移行先の設計のあと、解析する AI |
| `tests/bdd/support.mjs`・`sendmail.cjs`・`playwright.config.mjs`・`package*.json` | キットのテンプレート。変えない | キット |
| `migration/runs/old/<機能 ID>.json`・`migration/runs/new/…` | 実行の結果と証拠（画面写真・行・メール） | `bdd.mjs run` |
| `migration/review/<機能 ID>/` | レビューの HTML、取り込んだ回答（`answers/`）、指摘・差・手動確認・例外の判断履歴（`resolutions.json`）、合意（`agreed.json`） | `bdd.mjs review`・`import`・`resolution import`・`decision import`・`agree` |
| `migration/runs/finish.json`・`acceptance.json` | 自動検査と最終受入 | `bdd.mjs finish`・`accept` |

`tests/bdd/` のうち `adapters/new.mjs`・`adapters/new/`・`paths.json` 以外は、**レビューに出したら固定**です。固定は機能ごとです。機能だけのファイル（`steps/<機能 ID>.mjs` か `steps/<機能 ID>/` の中、`adapters/old/<機能 ID>.mjs`）は、その機能だけに効きます。ほかのファイル（共通のステップ、`adapters/old.mjs` など）は全機能に効くので、変えるとすべての機能で次のことが起きます。後の機能のための関数は `adapters/old.mjs` に足さず、その機能の `adapters/old/<機能 ID>.mjs` に書きます。

- レビューの HTML を作った後に変えると、`agree` が止まります。もう一度元のシステムで通し、HTML を作り直して聞き直します。人が変更を読んで「確かめる内容は減っていない」と判断したときだけ、`agree --tests-changed-after-review` で合意でき、変わったファイルが agreed.json に残ります。
- 合意の後に変えると、関係する機能の合意と新旧の実行結果が古くなり、`run new`・`check`・`finish` が止まります。元のシステムで通し直し、差を人が確認して再合意し、新しいシステムで再実行します。`--tests-changed-after-review` は回答時と合意時のテスト版の組にだけ効きます。次の変更には使えません。
- `adapters/new.mjs`・`adapters/new/<機能 ID>.mjs`・`paths.json` は新しいシステムに合わせて書くので固定しません。追加・変更・削除のどれでも新側の実行と完了だけを無効にします（機能だけのファイルなら、その機能だけ）。業務合意と元の実行結果は残ります。`check` が毎回名前を出すので、完了にする前に人が読みます（ここで答えを作れば、ステップは通ってしまいます）。
- ステップ（`steps/`）が `side` や `SPEC_RELAY_SIDE` で新旧を分けていると、`run` が止まります。`tests/bdd/` の中のリンク（ジャンクション）も、指す先を固定できないので止まります。

キットが書く記録（`migration/approvals.json`、実行の記録と画面写真、取り込んだ回答、指摘の処置、合意、レビューページの記録、`migration/runs/finish.json`）には封印（中身のハッシュ、`sealed`）が付きます。後から書き換えられた記録は、`status`・`check`・`finish` が名前を出して止まり、それを根拠にするコマンド（`agree`・`run new`・`review`・`compare`）も止まります。判断履歴と最終受入は封印必須です。その他の封印のない記録（封印が付く前の版が書いたもの）はそのまま受け付け、`status` が名前を挙げます。限界は [SAFEGUARDS.md](SAFEGUARDS.md)「限界」にあります。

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
- タグ：`@変更`（新しいシステムでわざと変える。元では実行しない）、`@元で未確認`（元では動かせない。元では実行せず、画面で目立たせる）、`@手動`（人が確かめる。どちらでも実行しない）、`@推定`（結果や外部の応答が推定。中身を読めない外部の API や、ソースのないライブラリ・リポジトリにないストアドプロシージャに頼る結果など）。`@推定` と `@元で未確認` のシナリオには、名前の下の説明に「何が推定か・なぜ動かせないか」を書きます（ないと `gaps` が挙げます）。機能やルールに付けたタグは、その下のシナリオすべてに付きます。「例」には付けられません（違う扱いの行は別のシナリオにします）。
- ID は大文字と小文字の違いだけでは区別しません（Windows のファイル名で同じになるため）。

ステップは、利用者と同じ見つけ方（`getByRole`・`getByLabel`・`getByText`）で画面を操作します。元と新しいシステムで違うもの（データの入れ方、パス）は `adapters/` と `paths.json` に置き、ステップの中で新旧を分けません。証拠は `evidence.shot(page, '説明')`・`evidence.table(題, 列, 行)`・`evidence.mail({ to, cc, bcc, subject, body })`・`evidence.text(題, 本文)` で残します。画面写真を残さなかったシナリオは、最後の画面が自動で残ります。

ステップの `adapter` は、共通の `adapters/<old|new>.mjs` に、その機能の `adapters/<old|new>/<機能 ID>.mjs` を足したものです。同じ名前の関数を両方に書くと、どちらが動くか分からなくなるので止まります。`snapshot()` だけは両方に書け、返した表を合わせて記録します（同じ表を両方で返すと、データを読めなかった記録になり、`gaps` が挙げます）。アダプターから `support.mjs` は読み込めません（`support.mjs` がアダプターを読み込むためです。`run` が理由を出して止まります）。環境変数は `process.env.名前` で読みます。ステップとアダプターは、ほかの機能だけのファイルと `tests/bdd/` の外のファイルも読み込めません（変わっても固定が気付けないため）。

ステップが何もしなくても、キットは毎回これを記録します（`migration/runs/<old|new>/<ID>.json`）。

| 記録 | 使い道 |
|---|---|
| 通った画面（パスとタイトル。シングルページアプリの画面の切り替えと、ポップアップなど別のウィンドウの画面も）と、ブラウザーがシステムへ送ったリクエスト（メソッドとパスとクエリ） | レビューの画面の流れ図、`gaps` の入口の確認、`compare` |
| ステップごとの確認（`expect`）の回数 | 何も確かめない「ならば」を `gaps` が見つける。`expect` は `../support.mjs` から読み込みます（`@playwright/test` の expect や `node:assert` は数えません） |
| データの変化（アダプターに `snapshot()` があるとき） | `compare` と `check` で新旧のデータの変化を比べる |
| 最後の画面 | `compare` で新旧の画面を画素で比べる |

新しいシステムのパスは `paths.json` で元のパスに読み替えて記録します（大文字小文字と末尾の `/` は区別しません。新しいシステムのパスも残ります）。`--base` と違うアドレスの画面（ほかのサイト）は記録しません。`localhost` と `127.0.0.1` は同じとみなします。`snapshot()` は `{ テーブル名: [行] }` を返す async 関数で、新旧で同じでなければならない列だけを返します（日時や採番した番号は入れません）。リセットの後と、シナリオの後に呼ばれるので、前提のステップが入れた行も「増えた行」になります。新旧のアダプターは同じ値を入れてください。値は文字にして比べます（`10` と `"10"` は同じ）。

### 書き込み回数と記録上限

例ごとの `writeCounts` は `[{ method, path, count }]` です。ブラウザーの画面（ポップアップなど別のウィンドウも含む）が対象システムへ送るリクエストのうち、GET・HEAD・OPTIONS を除き、メソッドを大文字にして元のパスごとに数えます。画面やリクエストの一覧で連続した同じ項目をまとめる前に数えるため、二重送信は「POST /complete.php　旧1回・新2回」と表示されます。再送が正当かは、保存された件数や注文番号などの業務キーと合わせて判断してください。

回数のキーには通常クエリを含めません。更新先を区別する必要がある案件では、新旧の実行時に同じ環境変数（例 `SPEC_RELAY_WRITE_QUERY_KEYS=action,id`）を設定します。指定したキーだけを名前順に並べ、同じキーの値の順序は保ちます。秘密情報を含むキーは指定しないでください。入口確認用の一覧には従来どおりクエリが残ります。

- `writeCounts: []` は監視した画面で書き込みが0回、`null` は画面を使わず対象外です。API シナリオの `request` フィクスチャなど、画面を経由しない送信は数えられません。
- 旧形式で項目がない場合は `counts-unknown` と表示し、残っている送信先の有無だけを比べます。回数を確認するには新しい `support.mjs` で再実行してください。
- 画面・リクエストの一覧はそれぞれ500件までです。超過すると `trailCut: true` が残ります。回数の集計は続けますが、入口の網羅が確認できないため `gaps` では問題として扱い、比較は `trail-cut` で未比較（`incomplete`）になります。

### データと外部送信の全件比較

`data.changes[テーブル名]` は追加行（`added`）・削除行（`removed`）の先頭各200行と、各方向の全件集計 `totals.added`・`totals.removed` を保存します。各集計は件数 `count` と SHA-256 の16進表記 `digest` です。実行後の `snapshot()` からは変化のないテーブルも含め、`stateAfter.tables` にテーブル別の行数を残します。実行後の取得失敗は `stateAfter.error` に残し、0件とは区別します。

テーブル名・列名は小文字にします。行内のオブジェクトは再帰的にキーを並べ替え、ネストしたキーの大文字小文字と配列の順序は保ちます。数値や真偽値は文字列にし、日時（Date）などは記録に残る JSON の形（ISO 8601 の文字列）にし、null と undefined は null にします。正規化した行の JSON 文字列ごとに出現回数を数え、キー順に並べた `[キー, 回数]` の配列を JSON 化し、UTF-8 でダイジェストを作ります。行の並び替えだけなら一致し、同じ行がもう1件あれば差になります。

外部 HTTP とメールも依存先ごとに先頭200件を残し、`outside.totals.calls[依存先]` と `outside.totals.mails[依存先]` に全件を集計します。キーは `outsideKey()` で、HTTP はメソッド・パス・クエリ・本文・応答ステータス・応答元、メールは送信者・宛先（CC・BCC も）・件名・本文・添付名を使います。データと外部送信の明細が上限を超えた場合（`cut: true`）でも全件集計で比較できます。集計が欠けている場合や取得エラーは未比較です。上限内の旧記録は明細から集計できます。

`summarizeComparison()` の第6引数に `{ required: ['writeCounts', 'data', 'stateAfter', 'outside'] }` のように必要な項目だけを指定できます。必須項目を両側で取得していないと「双方とも未取得」と表示し、未比較にします。双方で使わない任意項目は判定を妨げません。旧記録の回数不明や `page` 未使用は、回数が任意なら注意、必須なら未比較です。

## 画面のないシナリオ（API・バッチ）

画面のない入口も、同じシナリオで書けます。ステップが `page` を使わなければブラウザーは起動せず、証拠は画面写真の代わりに `evidence.table`（表）・`evidence.text`（テキスト）・`evidence.mail` で残します。レビューの HTML にはその表とテキストが出ます。最後の画面は残りません。結果のステップが `expect` で確かめる決まりは画面のあるシナリオと同じです。

### API

呼び出しは Playwright の `request` で送ります。パスは画面と同じく元のシステムのパスで書き、`at()` が `paths.json` の読み替えをします。

```gherkin
@id:API-001
シナリオ: 在庫が足りない注文は受け付けない
  前提 商品「コピー用紙」の在庫は 0 個である
  もし 注文 API に「コピー用紙」1 個の注文を送る
  ならば 応答は 409 で、理由は「在庫不足」と返る
  かつ 注文は保存されていない
```

```js
import { When, Then, expect, at, adapter, secret } from '../support.mjs';

let response; // シナリオの中でだけ使う（ステップの間で渡す値）
When('注文 API に「コピー用紙」1 個の注文を送る', async ({ request }) => {
  response = await request.post(at('/api/orders'), {
    headers: { authorization: `Bearer ${secret('TEST_API_TOKEN')}` },
    data: { items: [{ name: 'コピー用紙', qty: 1 }] },
  });
});
Then('応答は 409 で、理由は「在庫不足」と返る', async ({ evidence }) => {
  const body = await response.json();
  // 証拠には業務の人が判断できる形で残す。日時・採番・トークンのような
  // 毎回変わる値は除くか伏せる（残すと新旧の違いに見える）。
  evidence.text('注文 API の応答', JSON.stringify({ status: response.status(), reason: body.reason }, null, 2));
  expect(response.status()).toBe(409);
  expect(body.reason).toBe('在庫不足');
});
Then('注文は保存されていない', async ({ evidence }) => {
  const orders = await adapter.orders();
  evidence.table('注文', ['注文番号', '合計', '状態'], orders.map((o) => [o.no, o.total, o.status]));
  expect(orders).toHaveLength(0);
});
```

- 認証の値は、ステップでは `secret()`、アダプターでは `process.env.名前` で環境変数から読み、ファイルに書きません。画面用ログインのステップ（`signIn`）は API には効かないので、トークンの取り方はアダプターかステップに書きます。アダプターに置く場合は、新しいシステム側（`adapters/new.mjs`）が「翻訳だけ」になっているかを人が読みます（合意の後も変えられるファイルのため）。
- 応答の本文をそのまま証拠にすると、レビューの HTML を配る相手に個人情報やトークンが渡ります。業務の判断に要る項目だけに絞ってください。

### バッチ・帳票

入力を置く・実行する・出力を読む、をアダプターの関数にし、ステップは業務の言葉で書きます。実行はテスト用の写しに対してだけ行い、終わるまで待ってから結果を確かめます。

```gherkin
@id:BAT-001
シナリオ: 月末の締めで、未払いの請求が繰り越される
  前提 今日は 2026年12月31日 である
  かつ 未払いの請求が 2 件ある
  もし 月次締めバッチを実行する
  ならば 繰り越しの請求が 2 件、合計 12,000 円で作られる
```

```js
When('月次締めバッチを実行する', async () => {
  await adapter.runBatch('月次締め'); // テスト用の写しで実行し、終了まで待つ
});
Then('繰り越しの請求が 2 件、合計 12,000 円で作られる', async ({ evidence }) => {
  const rows = await adapter.carriedOver(); // 出力ファイルか表を、並び順をそろえて読む
  evidence.table('繰り越し請求', ['請求先', '金額'], rows.map((r) => [r.customer, r.amount]));
  evidence.text('バッチのログ（要点）', await adapter.batchLog());
  expect(rows).toHaveLength(2);
  expect(rows.reduce((sum, r) => sum + r.amount, 0)).toBe(12000);
});
```

- 出力ファイル（CSV・帳票）はアダプターが読み、日時・採番・並び順のような毎回変わるものをそろえて返します。帳票の見た目そのものは `@手動` のシナリオで人が確かめます。
- FTP やファイル共有への送信は受け口がないので、テスト用のフォルダーに向け、送られたファイルの中身を証拠にします。本番の相手には送りません。向け直せないものは、扱いを design.md で決めます。
- 日時のステップ（「今日は … である」）はブラウザーの時計も合わせるので、画面のないシナリオでもブラウザーが起動します。害はありませんが、画面の証拠は残りません。

### 入口と新旧の比較での扱い

- `gaps` の入口の確認はブラウザーが送ったリクエストで判定するので、API・バッチの入口は plan.md に `API: POST /api/orders`、`バッチ: 月次締め` のようにパスでない形で書きます。`?` として挙がり、人がシナリオで覆われているか確かめます。アドレスのまま（`POST /api/orders`）書くと、シナリオが通っていても「どのシナリオも通らない入口」と出ます。
- `compare` と `check` の「ステップが見ない所の違い」は、画面の差は出ず、書き込み回数は対象外と表示されます。データの変化（アダプターの `snapshot()`）と外部への送信は比べるので、画面のない機能では `snapshot()` を書くことが特に効きます。

## コマンド

移行するリポジトリのフォルダーで実行します（PowerShell の例。`<kit>` はキットのフォルダー）。

```powershell
# 導入スクリプト（setup.mjs）が tests/bdd/ と migration/features/ を作り、npm ci まで済ませます
node <kit>/scripts/bdd.mjs approve survey       # 人が調査を承認したことを記録（どの入口もどれかの機能に入っているか確かめる）
node <kit>/scripts/bdd.mjs approve design       # 人が移行先の設計を承認したことを記録

# 元のシステム（必ずテスト用の写し）のアドレスを渡す。起動コマンドがあれば --start で、なければ人が起動しておく
node <kit>/scripts/bdd.mjs run old --base http://localhost:8080 --reset "<テスト DB を戻すコマンド>"
node <kit>/scripts/bdd.mjs gaps ORD              # どのシナリオも通らない入口、何も確かめない「ならば」
node <kit>/scripts/bdd.mjs review ORD            # migration/review/ORD/review-ORD-<日時>.html
node <kit>/scripts/bdd.mjs import 回答.json 返信メール.txt   # フォルダーを渡すと、中の .json・.txt・.eml をすべて
node <kit>/scripts/bdd.mjs resolution import 処置.json  # 指摘がある場合
node <kit>/scripts/bdd.mjs agree ORD
node <kit>/scripts/bdd.mjs run new --base http://localhost:3000 --start "npm run start" --reset "<テスト DB を戻すコマンド>"
node <kit>/scripts/bdd.mjs check ORD
node <kit>/scripts/bdd.mjs compare ORD           # migration/runs/compare/ORD.html：新旧を並べて比べる
node <kit>/scripts/bdd.mjs ddl --new db/migration  # 元の DDL と新しいスキーマの名前（DATABASE.md）
node <kit>/scripts/bdd.mjs run old --base http://localhost:8080 --reset "…" --record   # 段階2の外部システムの応答を1回だけ記録
node <kit>/scripts/bdd.mjs finish --new db/migration  # 全機能が新しいシステムで1回の実行で通ったか、完了報告 migration/finish.md
node <kit>/scripts/bdd.mjs status               # 調査・設計の承認と、plan.md の機能ごとの状態と次にやること
node <kit>/scripts/bdd.mjs questions migrate    # 進行中の質問（questions.md）の構造化フィールドを questions.json に移す（任意・1回）
node <kit>/scripts/bdd.mjs questions sync       # questions.json を編集した後、表示の questions.md を作り直す
node <kit>/scripts/bdd.mjs reopen ORD            # 人が決めたときだけ：合意を退けて（agreed-<日時>.json に残す）やり直す
```

- `run` は Playwright を1並列・再試行なしで動かします。`--reset` のコマンドは、シナリオごとに実行の前に、移行するリポジトリのフォルダーで動きます（Windows では PowerShell）。そのコマンドは、キットが作ったテスト用のデータベース（名前が `_spec_relay` で終わり、印のあるもの）だけを戻します（[DATABASE.md](DATABASE.md)「テスト用のデータベース」）。`--feature ID` で機能を絞れます。この PC 以外のアドレスは拒否します（人がテスト用と言ったものだけ、`--allow-host` で明示して通します）。失敗したときは `--start` の出力の末尾を `migration/.work/<old|new>-system.log` に残します。
- 元のシステムで失敗したら、**誤っているのはシナリオかステップです。** 元のシステムは直しません。
- `review` は、元のシステムで実行するシナリオがすべて、今の文面と今の `tests/bdd/` のまま通っていないと作りません（`--draft` で下書きとして作れます）。
- `migration/runs/<old|new>/<機能ID>.json` は起動前に封印付きの `running` で上書きします。中断した記録や `execution` がない旧記録は「全体終了未確認」です。該当する側で再実行してください。
- 各例の結果と実行全体の結果（`execution`）を別々に保存します。全例が通っても、起動・生成・後処理の失敗、タイムアウト、必須例の証拠不足、実行中のテストや対象シナリオの変更があれば終了コードは 1 です。元の側で失敗すると正式レビュー・合意・新しい側の実行に進めません。どちらの失敗も完了を保留します。
- 自動実行の対象がない機能にも同じ実行 ID で `not-required` を記録します。`@手動` の確認は引き続き人が行います。
- `run new` は、合意が現在も有効で、元のシステムで必要な例が現行のテストで通っている場合だけ進めます。追加の異論・未処理の指摘・テストの変更でも止まります。
- `gaps` は、plan.md のその機能の「入口」のうち、元のシステムでどのシナリオも通らなかったもの（ブラウザーが送ったリクエストのパスとメソッドで判定）と、`expect` を1回も呼ばなかった「ならば」のステップを挙げます。入口には `/orders/*`（1階層）、`/admin/**`（何階層でも）、`/orders/{id}`・`/orders/:id`・`/orders/<id>`（1階層）、`/order.do?action=confirm`（そのクエリを含むリクエストだけ）、`POST /orders`（そのメソッドだけ）が書けます。パスでない入口（バッチ、メール受信など）は `?` として挙げ、人が確かめます。`review` も同じものを知らせます。
- `compare` と `check` は、新旧とも通ったシナリオについて、ステップが確かめていない所の違い（通った画面、書き込みの回数、データの変化と実行後の件数、外部への送信）を挙げます。読み取り（GET・HEAD・OPTIONS）は比べません（新しいシステムがシングルページアプリになると、API の読み取りが必ず増えるため）。わざとの違いかどうかは人が決めます。機能の自動検査は止めませんが、`finish` は未承認の差が残っていると止まります。`compare` のページは、最後の画面を新旧並べ、違う画素を赤で示します（ブラウザーの中で計算します）。

### 入口の担当と結果の検査

`migration/survey/inventory.md` の各入口は、`migration/plan.md` の「入口」にバッククォートで囲んで書きます。共用する場合、主担当の1機能だけに書き、他の機能では表の末尾に任意の「参照入口」列を足して記載します。従来の5列の表も使えます。参照入口を変更したときも調査を再承認してください。

| 表示 | 確かめること |
|---|---|
| `ENTRY_UNASSIGNED`、`ENTRY_MULTIPLE_OWNERS` | 主担当がない入口、または複数の機能に割り当てた入口を直してから調査を承認します。 |
| `ENTRY_REFERENCE_UNOWNED` | 参照入口と同じ入口を主担当の機能に書きます。 |
| `ENTRY_METHOD_OVERLAP` | `/orders` と `GET /orders` のように範囲が重なります。意図した記載かを人が確認します。この注意だけでは承認を止めません。 |
| `ENTRY_UNREACHED` | 主担当のシナリオで元の入口に到達したかを確認します。参照する機能の実行では代用できません。 |
| `NO_OUTCOME` | `@手動` を含む全シナリオで「ならば」を1つ以上書きます。手動の場合は人が確認する結果を書きます。 |
| `NO_ASSERTION` | 表示された例の該当ステップで、`../support.mjs` の `expect` を使って結果を確かめます。「ならば」に続く「かつ」も個別に検査します。 |
| `CHECKS_UNKNOWN` | 確認回数の記録がない、背景を含むステップ数と合わない、または値が不正です。`tests/bdd/support.mjs` を更新し、表示された側で再実行します。 |

割当の照合ではメソッドを大文字にそろえ、パスとクエリはそのまま使います。`get /orders` と `GET /orders` は同じ入口で、`POST /orders` は別の入口です。

`gaps` と `review` の注意は、全シナリオの「ならば」の有無と、元で実行する各例の確認回数を扱います。`@変更` と `@元で未確認` の自動例は、`check` と `finish` で新側の確認回数を検査します。`migration/finish.md` の「入口到達」は主担当の入口のうち実際に到達した数、「期待値の検証」は対象の自動例のうち全結果ステップで確認した例の数です。

## 書かれていない動きの処置

`status --json` の各機能で、`canAgree` は今合意を記録できるか、`agreementValid` は保存した合意が今も有効かを示します。`canRunNew` は新側の実行可否、`automaticDone` は機能の自動検査結果です。`reasons` の `code` と `nextAction` で保留理由と次の操作を確認できます。全機能の一括実行、差の判断や未回答の質問は引き続き `finish` でも確認します。

同じシナリオの同じ版について、回答者ごとに最新の回答を採用します。同じ人の同時刻の回答が食い違うときは、本人に確認して新しい日時で回答し直してもらいます。別の人の異論でも合意と完了を保留します。期待値・タグ・手順を変えたシナリオは再実行と再回答が必要です。以前の回答は履歴に残り、コメントだけの変更ならそのまま照合できます。

全員が「このままでよい」でも、書かれていない動きがあれば、`import` の表示か `status --json` の `findings` で `findingId` を確認します。機能 ID、回答者、空白や改行を整えた本文が同じ指摘は、書き出し直しても同じ ID です。人が判断した内容を次のように別ファイルに書き、`bdd.mjs resolution import 処置.json` で取り込みます。

```json
{
  "feature": "ORD",
  "resolutions": [
    {
      "findingId": "ここを表示された指摘IDに置き換える",
      "disposition": "linked",
      "linkedScenarioIds": ["ORD-001"],
      "reviewer": "営業部 佐藤",
      "at": "2026-12-20T10:30:00+09:00"
    }
  ]
}
```

- `linked` では、その機能に現存するシナリオを1件以上指定します。例が足りなければ先に追加してレビューします。
- `excluded` では `linkedScenarioIds` を外し、対象外と決めた理由を `reason` に書きます。
- `question` では `linkedScenarioIds` を外し、既存の「進行中の質問」の ID を `questionId` に書きます。答えは従来どおり `migration/questions.json`（未移行なら `questions.md`）に記録します。回答と、その指摘への `linked` または `excluded` の両方が揃うまで保留します。後の処置も同じ質問を参照します。

判断者 `reviewer` と時差付き日時 `at` を各処置に書き、判断を更新するときは新しい日時にします。封印付きの `resolutions.json` は直接編集しません。指摘や処置が変わったら再合意します。`agreed.json` にシナリオとテストの版、指摘と処置を保存し、以前の合意は `agreed-<日時>.json` に残します。

## 外部のシステム

元のシステムが呼ぶ外のシステム（別システムの API、メール）は、実行のあいだキットが受け持ちます。新旧の両方のシステムを、設定でこの PC の受け口に向けます（本番の相手には何も送りません）。どちらも同じ受け口・同じ応答なので、新旧で同じ条件になります。

`tests/bdd/stubs.json` に、依存ごとに1つ書きます。

```json
{
  "warehouse": { "kind": "http", "port": 9101, "level": 4 },
  "zip":       { "kind": "http", "port": 9102, "level": 2, "target": "https://zip.test.example.jp" },
  "mail":      { "kind": "mail", "port": 2525, "folder": "migration/.work/mail" }
}
```

| 段階 | 動かし方 | 応答 |
|---|---|---|
| 1 検証環境 | 呼び出しを `target`（相手の検証環境）へそのまま送り、記録だけする | 相手の検証環境 |
| 2 記録と再生 | `run old --record` のときだけ `target` へ送り、応答を `stubs/<名前>/<機能 ID>.recorded.json` に残す。以後は新旧ともその記録で答える | 記録 |
| 3 契約から作る | 仕様書や型定義から応答を書く。その応答を受けたシナリオには `@推定` を付ける（`gaps` が確かめる）。段階1・2 でも、応答ファイルやステップ、別の呼び出しの記録が答えたシナリオには `@推定` が要ります | 応答ファイル |
| 4 送らない | 送金・メール・ほかのシステムへの書き込みなど、取り消せない呼び出し。どこにも送らず、受けた中身を新旧で比べる | 応答ファイル |

段階1・2 の `target` は `--base` と同じ決まりで確かめます（段階3・4 に書いた `target` も、後から段階を変えたときの落とし穴にならないよう同様に検査します）。http/https だけ、ユーザー名・パスワードやクエリ・フラグメントは書けません。この PC 以外のアドレス（上の例の `zip.test.example.jp` など）は、人が検証環境と言ったものだけ、`run` のコマンドに `--allow-host zip.test.example.jp` と明示して通します。明示がないと `run` は止まります（本番のアドレスを書き間違えても、そこへは送りません）。

- **応答ファイル**：`stubs/<名前>/*.json`（全機能で共通）と `stubs/<名前>/<機能 ID>.json`（その機能だけ）。中身は `[{ "method": "POST", "path": "/shipments", "status": 201, "json": { "accepted": true } }]` のような一覧で、`path` には `*`（`/` を含めて何文字でも）、`query`、`scenario`（そのシナリオだけ）も書けます。ステップが `outside.reply(名前, 応答)` でそのシナリオだけの応答を決めることもできます。どれにも当たらない呼び出しには 501 を返し、`run`（新旧とも、出力の「Outside systems:」）と `gaps` が知らせます。
- **メール**：SMTP の受け口（`port`）か、.eml を置くフォルダー（`folder`）か、その両方です。.NET の `SpecifiedPickupDirectory` はフォルダーに書きます。PHP は php.ini の `sendmail_path = "node C:/リポジトリ/tests/bdd/sendmail.cjs C:/リポジトリ/migration/.work/mail"` でフォルダーに置けます（Windows でも動きます。`node` は PATH にあるものを使い、パスは `/` で区切り、空白を入れないでください）。Windows の PHP は、`sendmail_path` を書かずに `SMTP = 127.0.0.1` と `smtp_port = <port>` で SMTP の受け口へ送ることもできます。ISO-2022-JP や Shift_JIS のメールも、件名と本文を文字で比べます。BCC は、SMTP で届いた宛先か .eml の `Bcc:`・`X-Receiver:` の行から読みます。フォルダーは `tests/bdd/` の外に置きます。
- **受け口のアドレス**：受け口は `127.0.0.1` で待ちます。システムの設定にも `localhost` ではなく `127.0.0.1` を書きます（Windows は `localhost` を先に IPv6 の `::1` で試すことがあります）。システムが WSL・Docker・仮想マシンの中で動くときは、その依存に `"host": "0.0.0.0"` を足します。
- **記録されるもの**：シナリオごとに、システムが送った呼び出し（メソッド・パス・本文・どこが答えたか）とメール（宛先・件名・本文）を実行の結果に残します。メールはレビューの HTML にも出ます（ステップが見せなかったものは1通ずつ自動で。件名が同じでも、宛先が違えば別のメールです）。ステップは `outside.calls(名前)` と `outside.mails(名前)` で確かめられます。`compare` と `check` は、新旧で違う呼び出しやメールを挙げます（JSON の本文はキーの順を問いません。Shift_JIS など UTF-8 でない本文とクエリは、バイトのまま比べます）。
- 応答ファイルと記録は、ステップと同じく**レビューに出したら固定**です（機能ごとのファイルはその機能だけ、共通のファイルは全機能に効きます）。記録し直したら、もう一度 `run old` してから HTML を作ります。
- 相手の接続先を設定で変えられない元のシステムは、hosts ファイルやプロキシで向け直します。それもできないときは、そのシナリオを `@元で未確認` にするかを人が決めます。

## 元のシステムを動かせるか

導入のときに聞き、`migration/kit.json` の `oldSystem` に残します（`setup.mjs --old-system`）。テスト用の写しの用意には日数がかかることが多いので、導入で聞くのはこれと設定の確認の2つだけです。詳しい答えは `migration/survey/hearing.md` に書きます。導入のときは「分からない」（`unknown`）でもかまいませんが、調査を承認するまでに決めます（調査のあとの質問で聞き直します）。

| 答え | 進め方 |
|---|---|
| `runs`（動かせる） | 全シナリオを元で実行します。3回直しても通らないシナリオだけ、人に `@元で未確認` か `@手動` かを聞きます |
| `partly`（一部だけ） | design.md「元のシステムの動かし方」に動かせない所を書き、そこのシナリオは最初から `@元で未確認`（理由つき）にします |
| `none`（動かせない） | `run old` は止まります。全シナリオが `@元で未確認`（理由つき）で、`gaps` はそれだけを確かめます。レビューの HTML と `finish.md` に「すべてプログラムを読んで書いた」と出ます。読んだだけの合意なので、ずっと弱くなります |
| `unknown`（まだ分からない） | 調査のあとの質問で聞き直します。それでも分からなければ、いったん `none` で進めることを勧めます |

動かせないときも、まず写しを動かす方法を探すことを勧めます（仮想マシンやコンテナ、個人情報を伏せたデータベースの写し）。外部のシステム・日時・ログインはキットが代わりを受け持つので、それらが理由で動かせないことは少なくなっています。後で動かせるようになったら `setup.mjs --old-system runs --apply` で記録し直し、元で実行します。

## ログイン

ログインはキットのステップで書きます。ステップは新旧で同じで、ログインの仕方はアダプターの `signIn({ page, context, user, secret })` が受け持ちます。

```gherkin
前提 「営業担当」としてログインしている
```

- 画面で ID とパスワードを入れるシステムは、テスト用アカウントで画面からログインします。値は、引数で渡される `secret` を使い、`secret('OLD_SALES_PASSWORD')` のように環境変数から読み、ファイルに書きません。
- SSO・外部の IdP（SAML、OpenID Connect、Entra ID、Okta など）・Windows 統合認証は、本番の IdP や AD に向けません。相手のテスト用テナントがあればそれを使い、なければテストのときだけ有効な差し替えにします（元：開発用のログイン設定や認証を外した検証環境、新：テスト用のプロファイルでだけ読む固定の利用者など）。役割と権限は新旧で同じにします。
- 差し替えが本番で無効なことは、design.md「ログインの扱い」の表に書き、`finish.md` で人が確かめます。
- IdP の画面やリダイレクトそのものは移行しない部分です。新しいシステムの検証環境で本物のログインを1回確かめる `@手動` のシナリオにします。
- `signIn` がないアダプターでこのステップを動かすと、シナリオは失敗し、理由が出ます。

## 日時

その日の日付で動きが変わるもの（年末年始、月末の締め、有効期限）は、キットのステップで日時を決めます。

```gherkin
前提 今日は 2026年12月29日 である
前提 現在は 2027年3月31日 23:59 である
```

日付は `2026-12-29`・`2026/12/29` でも書けます。時刻がなければ 12:00、時刻は日本時間です。このステップはブラウザーの時計を合わせ、アダプターの `setNow(date)` を呼びます。`setNow` は、そのシステムが日時を知る方法に合わせて書きます（シナリオの後に `setNow(null)` で戻します）。

- 新しいシステムは、テストのときだけ日時を差し替えられる作りにします（Spring なら `Clock` を Bean にして、テスト用の設定で読む、など）。実装担当がそう作ります。
- 元のシステムは、できるものから選びます：日時を設定から読む作りならその設定、プロセスの時計をずらす仕組み（Linux の libfaketime など）、時計をずらした検証用の仮想マシン、PHP の拡張（uopz など）。どれもできないときは、テストデータの日付を今日からの相対で入れる書き方を考え、それも無理なら `@元で未確認` にします。
- `setNow` がないアダプターでこのステップを動かすと、シナリオは失敗し、理由が出ます。

## 仕上げ

全機能が完了したら、全機能を新しいシステムで**1回の実行で**動かし（`run new` に `--feature` を付けない）、`finish` を実行します。後から作った機能が前の機能を壊していないことを確かめるためです。

`finish` は、調査と設計の承認、全機能の合意と新しいシステムでの通過、1回の実行であること、`gaps` が挙げるものがないこと、ステップが見ない所の新旧の違い（`compare`）に未承認がないこと、元に DDL があれば新しいスキーマの名前（`--new`）を確かめ、`migration/finish.md` に完了報告を書きます。違いが残っているときは、人が `compare` のページで1つずつ意図したものかを決め、意図しないものを直します。人が認めた差だけを個別に記録します。

報告には、機能ごとの結果、人が確かめる `@手動`、元で確かめられなかった `@元で未確認`、意図して変えた `@変更`、外部の応答を推定した `@推定`、外部のシステムの段階、残っている新旧の違い、plan.md の「決めたこと」が入ります。

### 差とタグ別の判断を記録する

```sh
node <kit>/scripts/bdd.mjs run new --base http://localhost:8080 --build-id sample-build-27
node <kit>/scripts/bdd.mjs decision list PRINT --json
node <kit>/scripts/bdd.mjs decision import 判断.json --build-id sample-build-27
node <kit>/scripts/bdd.mjs finish --build-id sample-build-27 --new db/migration
node <kit>/scripts/bdd.mjs accept --reviewer 受入担当A --reason "申請票27を確認" --build-id sample-build-27 --new db/migration
```

`decision list ID [--json]` で履歴、現在の差の ID と承認状況、不足記録を確認します。`decision import FILE [--build-id ID]` は次のような単一の判断か、`{"feature":"PRINT","decisions":[...]}` を取り込みます。`schemaVersion` は省略または 1 です。従来の `resolution import` と同じ封印付きの `migration/review/<ID>/resolutions.json` に追記します。同じ対象の判断を変えるときは新しい日時を指定します。

```json
{"schemaVersion":1,"kind":"manual-observation","feature":"PRINT","scenario":"PRINT-001","action":"review","result":"passed","buildId":"sample-build-27","evidenceRef":"acceptance/PRINT-001/print-check-27.pdf","reviewer":"受入担当A","reason":"印刷した帳票の合計、改ページ、承認欄を確認した","at":"2026-12-18T15:00:00+09:00"}
```

各判断には `kind`、`action`、担当者 `reviewer`、理由 `reason`、タイムゾーン付きの日時 `at` が必要です。`action` は手動確認が `review`、その他は `approve` です。タグの判断には対象の `scenario` も指定します。

| タグ | 元／新 | 必須の kind | 追加項目と確認内容 |
|---|---|---|---|
| 通常 | 自動／自動 | 差があれば `difference-approval` | 同じ版で比較し、意図した差の `differenceId` を指定 |
| `@変更` | 対象外／自動 | `difference-approval` | `oldExpectation`、`newExpectation`、変更理由。変えない保存・連携は通常の別シナリオで検証 |
| `@手動` | 手動／手動 | `manual-observation` | `result`（`passed` または `failed`）、`buildId`、`evidenceRef`。手順 `procedure`、旧側を実行できない理由 `oldUnavailableReason` は任意 |
| `@元で未確認` | 実行不可／自動 | `unverified-approval` | 実行できない理由 `unavailableReason`、コード等の根拠 `basis`、残る不確実性への判断 |
| `@推定` | 自動／自動 | `estimate-approval` | 推定した外部応答の範囲 `scope` と理由。実連携確認が必要なら別の確認票を作り、任意の `followUp` に記載 |

`@変更` の `difference-approval` は `scenario`、比較で見つかった差の `difference-approval` は一覧からコピーした `differenceId` を使います。両方の指定はできません。未比較の例は再実行してください。差の ID は機能・シナリオ・例・差の種類・対象・新旧の値のハッシュから計算します。同じ差でテスト版と新側専用ファイルが一致すれば、一括再実行で実行 ID やビルド ID が変わっても承認は有効です。新しい差や値の変更は改めて確認してください。

`@手動` の `manual-observation`、`@元で未確認` の `unverified-approval`、`@推定` の `estimate-approval` と `@変更` の承認はシナリオ・テスト・新側専用ファイルの版に結び付きます。各タグの最新の判断を使います。

- ビルドは各コマンドの `--build-id`、次に機能の新側実行記録の `buildId` を使います。手動確認は判明したビルドと一致するときだけ取り込めます。実行記録がない手動のみの機能では取込・仕上げ・受入のそれぞれに明示してください。手動のみなら「自動実行対象なし」と表示します。
- `evidenceRef` はリポジトリ内の実在する通常ファイルへの相対パスです。絶対パス、ドライブ、UNC、リンク、`..`、Windows 予約語、末尾のドットや空白は使えません。取込時の SHA-256 と再照合し、変更・消失やビルドの変更・未確認は再確認待ちです。
- 氏名の自由入力では本人認証はできません。レビュー済み PR や既存の申請記録に結び付けて承認者を確認してください。

### 自動検査と最終受入

| 状況 | finish の終了コードと表示 | accept |
|---|---|---|
| 未比較・未承認差・合意失効など | 1 要修正 | 不可 |
| 最新の有効な手動確認が不合格 | 1 手動確認で不一致・要修正 | 不可 |
| 手動確認・タグ別の判断が未提出または失効 | 0 自動検査完了・手動確認待ち | 不可 |
| 必要な記録がすべて有効 | 0 最終受入待ち | 可 |
| 受入後、対象の版が同じ | 0 受入済み | 記録済み |
| 受入後に対象の版や証拠が変化 | 現状で再判定、受入の再確認が必要 | 現行の証拠を確認して再受入 |

人が報告を確認して決めたら `accept --reviewer NAME --reason TEXT [--build-id ID] [--at ISO] [--new PATH...]` で再検査し、最終判断を `migration/runs/acceptance.json` に封印します。日時の省略時は現在時刻です。元に DDL がある場合は `finish` と `accept` の両方に `--new` が必要です。`status --json` と `migration/runs/finish.json` の `automaticDone` は自動検査、`manualPending` は不足・失効・不合格の内訳です。最終受入が必要な処理は `accepted` を明示的に確認してください。

**移行時の注意**　`finish --accept-differences` は案内のみで、一括承認できません。旧形式の表示行は `legacyAcceptedDifferences` に履歴として保持し、自動変換しません。`decision list` で現行の差を確認し、1件ずつ `decision import` で承認してください。新しい `acceptedDifferences` は機能 ID ごとの承認済み differenceId 配列です。

## レビューの HTML

1つの HTML ファイルに、画面写真も含めてすべて入っています。外のサーバーや CDN は読みません。

- 配るときは共有フォルダーか Teams を使います。メールは .html の添付を落とすことがあります。1ページは 40 シナリオ程度までにしてください（超えると `review` が知らせます）。
- 回答者は、ファイルを保存してから Edge か Chrome で開き、シナリオごとに「このままでよい」「変えたい」「使っていない」「分からない」から選び、必要ならコメントを書きます。回答はそのブラウザーに自動で保存され、閉じても続きから答えられます。
- 最後に「回答を書き出す」で JSON を保存して返送します。ファイルを送れないときは「回答をコピー」でメール本文に貼ります。1通に何人分かの回答が入っていれば（返信の引用や転送）、すべて取り込みます。取り込み用のブロックは、引用（`>`）や改行、HTML メールの書式、quoted-printable が入っても取り込め、途中が変わっていれば `import` が止まります。Outlook の .msg ファイルは読めないので、メールの本文を .txt に貼って取り込みます。
- テストを直して HTML を作り直したときと、下書きの後に本番の HTML を配ったときは、同じブラウザーで開いても選び直してもらいます。見る証拠が変わっているためです。書いたコメントは残ります。
- 2回目からは、「このままでよい」と答え済みのシナリオは折りたたまれ、前回から変わったシナリオには「変更あり」と、前と今の行が出ます。
- 元のシステムで通った画面を、機能全体の流れ図（シナリオが始まる画面は色付き、前の画面に戻る動きは点線）と、シナリオごとの「画面の流れ」で示します。

## 合意の決まり

- 各シナリオに、今の文面への「このままでよい」が1人以上あり、ほかの答え（各回答者の最新）がないこと。
- 元のシステムで実行するシナリオは、今の文面のまま元のシステムで通っていること。
- 文面が変わったシナリオは、前の回答が数えられず、もう一度聞きます。文面には、シナリオの名前・説明・タグ・手順・例の表（手順で使っていない列の値も）のほか、属するルールの名前と説明、機能とルールのタグ、背景の手順が入ります（機能の説明は入りません）。
- 回答した HTML を作った後に `tests/bdd/` が変わっていないこと（上の「置き場所」）。
- 同じ人の回答は、書き出した時刻が新しいものだけが数えられます。名前の書き方が変わると別の人として扱うので、前の回答が残ります。

## キットのテスト

`npm test` の前に、テンプレートの依存を1回入れます（`npm ci --prefix templates/bdd --ignore-scripts`）。PHP と Playwright で本当に通す試験は `SPEC_RELAY_E2E_REAL=1` のときだけ動きます（`tests/bdd.test.mjs` の最後。見本の店は `tests/fixtures/bdd-shop/`）。

## 旧コードから見つけた条件と例を照合する

任意の解析を使う案件では、調査時に `bdd.mjs inventory scan` を実行し、人が条件と必要な例の対応表を記入します。シナリオを書いた直後、旧側の実行後、新側の実行後に `bdd.mjs inventory check ORD [--json]` で確認します。例えば ORD-004 があっても、年始の2行がなければその日付を指摘します。期待値は「ならば」と「例」に書き、対応表には入力と必要な観測先を指定します。

対応表がなくても、同じコマンドが、シナリオの `# 元:` がどれも触れていない条件と書き込みを、ファイルと行番号で挙げます（注意だけで、完了は止めません。[INVENTORY.md](INVENTORY.md#シナリオの元との照合)）。

`gaps`・`status`・`finish` でも同じ照合を行います。`warn` は注意を報告し、`required` では未解決の必須項目が完了を保留します。設定・対応表の書式と境界値の選び方は [INVENTORY.md](INVENTORY.md) にあります。
