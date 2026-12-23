# データベースの扱い

古いシステムは、ロジックの一部をデータベースの中に持っていることがよくあります（ストアドプロシージャ・トリガー・ビュー・制約や既定値・定期ジョブ）。シナリオは画面とデータの結果で振る舞いを確かめるので、データベースの中のロジックも、シナリオが通るかどうかで確かめられます。

| 工程 | データベースについてやること |
|---|---|
| 1. 調査 | 使っているデータベースと、その定義（DDL）がどこにあるかを `migration/survey/database.md` に書きます。リポジトリに定義がなければ、人が書き出して `migration/survey/db/<データベース>/` に置きます（下の「定義を書き出す」） |
| 2. 移行先の設計 | `migration/design.md` の「データベース」で、名前を合わせる決まりと例外、DB の中のロジックを残すか移すか、「テスト用のデータベース」で、キットが作る専用のデータベースと、その作り方・戻し方（`--reset`）を決めます |
| 3〜4. シナリオ | データを確かめるステップは、保存された行をアダプター（`adapters/old/<機能 ID>.mjs`、全機能で使うものは `adapters/old.mjs`）の関数で読み、`evidence.table` で証拠に残します。実行の前に毎回 `--reset` でテストデータを戻します |
| 6. 新しいシステム | 同じ名前の関数を `adapters/new/<機能 ID>.mjs`（共通のものは `adapters/new.mjs`）に書き、新しいシステムの行を読みます。名前を合わせていれば、ほとんど同じ関数になります |

## 名前を合わせる決まり

元のシステムに DDL があるときは、**新しいシステムのテーブル名・カラム名・カラムの数を、元とできるだけ同じにします。** 型は、移行先のデータベースで同じ意味になるものにします。

- 許される例外は2つだけです。移行先のフレームワークが必要とするテーブルを足すこと（Spring Session の `SPRING_SESSION` など）と、それで要らなくなる元のテーブルをなくすこと（元のセッションテーブルなど）。
- 例外は `migration/design.md` の「データベース」の表に1行ずつ書き、人が確かめます。実装担当は、表にない違いが要るときは作らずに報告します。
- 名前が同じなら、新旧で同じテストデータを入れ、同じ行を読んで比べられます。データ移行も単純になります。

### 名前を機械で比べる

```powershell
node <kit>/scripts/bdd.mjs ddl --new src/main/resources/db/migration
```

- 元は `migration/survey/database.md` の「DDL のファイル：」に書いたファイルかフォルダー（`--old` で別のものも渡せます）。新は、移行先のマイグレーションのフォルダーか、テスト用データベースから書き出した DDL です。
- `CREATE TABLE`、`ALTER TABLE` の列の追加・削除・名前の変更（`RENAME COLUMN`、MySQL の `CHANGE`）、テーブルの名前の変更、`DROP TABLE` を、ファイル名の順（`V1__`、`V2__`、…`V10__`）に当てはめて読みます。区切りは `;`、`GO`、`/` の行です。文字コードは UTF-8・UTF-16（SSMS の「スクリプトの生成」の既定）・Shift_JIS を読みます。日本語のテーブル名・カラム名も読みます。
- 名前は引用符・角かっこ・スキーマ名・大文字小文字を除いて比べます。型は比べません。同じ名前の表が2つのスキーマにあるとき（`dbo.orders` と `history.orders`）は別の表として、まずスキーマ名の同じものどうしを比べます（`dbo`・`public`・スキーマ名なしは同じとみなします）。
- 読めないもの（`CREATE TABLE ... AS SELECT`、`LIKE`、SQL Server の `sp_rename`）は「Note」で知らせます。その表は design.md に書きます。元の DDL から1つも表が読めないときは、比べずに止まります。
- 元にあって新にないテーブルとカラム、新にだけあるもの、カラムの数の違いを挙げます。design.md の表の1列目に `` `テーブル` `` か `` `テーブル.カラム` `` と書いたものは「なくしてよい」、2列目に書いたものは「足してよい」として通します。カラムは必ずテーブル名を付けます（`` `tax` `` だけでは、どのテーブルのカラムも許しません）。2つのスキーマにある名前の表は、`` `history.orders` ``・`` `history.orders.tax` `` のようにスキーマ名も付けます。

## SQL Server 同士で型・制約を詳しく比べる

新旧がともに SQL Server の場合だけ使えます。異なる製品の型や式の意味は変換しません。**書き出しは実機未検証です。** 下の任意実行テストで、専用の使い捨て環境での動作を先に確認してください。

1. 下の「テスト用のデータベース」に従い、新旧それぞれに専用の検証用 DB を用意します。両方とも名前の末尾が `_spec_relay` で、キットの印 `spec_relay.spec_relay_owner` が必要です。本番には接続しません。
2. `templates/test-db/sqlserver/export-schema.ps1` も `db-common.ps1` と同じ `migration/scripts/` に写します。検証環境の `TEST_DB_SERVER` と認証設定を確認します。サーバーが違う場合は書き出すごとに切り替えます。`-Database` の省略時は共通設定の `$Db` です。
3. 定義を変更していない時間帯に、リポジトリの根で次を実行します。書き出しは読み取り専用です。DB がない、名前・印が合わない、DB の `VIEW DEFINITION` もサーバーの `VIEW ANY DEFINITION` もない、定義が読めない、JSON が壊れている場合は判定不能で止まります。失敗したら以前のファイルを使い回さず、原因を直して取り直します。JSON には式やトリガー本文も含まれるため、保管先と共有範囲に注意します。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File migration/scripts/export-schema.ps1 -Database sales_old_spec_relay -OutFile old.json
powershell -NoProfile -ExecutionPolicy Bypass -File migration/scripts/export-schema.ps1 -Database sales_new_spec_relay -OutFile new.json
node <kit>/scripts/bdd.mjs ddl --new db/new.sql --schema-old old.json --schema-new new.json
```

元の DDL がない場合は `--new db/new.sql` を省いて詳細だけ比べられます。元の DDL がある場合は従来の名前比較も行います。`ddl` の終了コードは未承認の差があれば 1、片側しかない場合や読めない場合は 2、差がないかすべて判断済みなら 0 です。

仕上げ・受入で必須にするときは `migration/survey/database.md` に `SQL Server詳細比較：必要` と書きます。空欄・不要・行なしの場合は任意です。`finish` と `accept` には毎回 `--schema-old old.json --schema-new new.json` を渡します。元の DDL があれば `--new` も必要です。`status` は仕上げ記録のパスから読み直します。ファイルの内容や例外の判断を変えたら受入を再確認します。

### 比べる範囲と例外

- 印の表、どのスキーマでも `$Keep` にある名前の表（移行履歴など）、システム表を除きます。テンポラル表の履歴表も独立した表として比べます。スキーマ名と表名、さらに列名で対応付けます。識別子と型名の大文字小文字は区別しません。
- 両方にある列どうしの並び（削除した列の欠番や、途中に足した列では差にしません）、型（ユーザー定義型と基の型）、長さ、精度、スケール、NULL 許容、照合順序、自動採番の開始値・増分、既定値、計算式と永続化を比べます。
- 主キー・一意制約・索引の列順、降順、付加列、一意性、クラスター化、フィルター、無効化を調べます。ヒープと仮想索引は除きます。外部キーの参照先・列順・更新削除動作、チェック式と対象列、無効化・信頼状態も比べます。制約・索引は自動生成名を無視し、種類ごとに内容と個数を比べます。
- 表のトリガーは名前で対応付け、イベント、代替実行、無効化、定義を比べます。式は文字列リテラル内の空白・大文字小文字を保ち、外側の空白・大小文字・余分な外括弧を整えます。式の意味の同一性、ビュー、ストアド、ジョブ、物理配置、実際の更新結果は判定しません。

詳細の例外は人が判断し、オーケストレーターが `migration/schema-exceptions.json` に記録します。`design.md` の表で認めた名前の追加・削除は詳細の例外にはなりません。両方で差が出たら、それぞれ判断します。

```json
{
  "schemaVersion": 1,
  "exceptions": [
    {
      "target": "dbo.Orders.Total",
      "property": "type.scale",
      "old": "2",
      "new": "0",
      "reason": "この表の金額は整数だけを扱うと確認した",
      "reviewer": "田中"
    }
  ]
}
```

出力行から対象・プロパティと矢印の左右の値をそのまま写します。`old` と `new` は正規化後の JSON 表記を文字列にしたものです。たとえば NULL 許容は `"false"` から `"true"` と書きます。型名が `"decimal"` と出力された場合は、両端の引用符も値の一部なので、JSON ファイルでは各引用符の前に `\` を付けます。制約の配列は全体で照合します。4 項目が完全に一致し、理由と判断者がある差だけが判断済みになります。

## 更新結果をシナリオで確かめる

同じ注文を 2 回送る、保存途中で失敗する、締切直前と直後に操作する、別ユーザーが先に承認する例を検討します。ストアドやトリガーによる更新も含め、処理前後の注文・在庫・監査履歴・外部送信の件数と業務キーを記録します。「必ず 1 件」などと先に決めず、旧側で観測した結果を期待値にして新側と照合します。

## 定義を書き出す

定義がリポジトリにない（または古い）データベースは、人が書き出します。AI はデータベースに接続しません。頼めばコマンドの実行は手伝いますが、相手のデータベースとサインインはあなたが決めます。

- 本番ではなく、**複製か開発用のデータベース**から書き出してください。
- 置き場所は `migration/survey/db/<データベースの短い名前>/` です。**UTF-8** で保存し、リポジトリにコミットします。フォルダーは先に作っておきます（`New-Item -ItemType Directory -Force "migration/survey/db/sales"`）。
- パスワードや接続文字列は、コマンドにもファイルにも書きません。Windows 認証を使うか、環境変数（例：`SR_DB_USER`）やパスワードの入力を使います。

データベースごとの書き出し方の例です（2026-11-15 時点の各製品の公式文書をもとにしています。Windows の実機ではまだ試していません）。

### SQL Server

[SqlPackage](https://learn.microsoft.com/sql/tools/sqlpackage/sqlpackage-extract) の Extract で、オブジェクトごとの .sql ファイルにします。`/p:ExtractTarget=SchemaObjectType` で、スキーマ名と種類ごとのフォルダーに分かれます。

```powershell
dotnet tool install -g microsoft.sqlpackage
SqlPackage /Action:Extract /SourceServerName:"localhost" /SourceDatabaseName:"Sales" /SourceTrustServerCertificate:True /TargetFile:"migration/survey/db/sales" /p:ExtractTarget=SchemaObjectType
```

- サインインを指定しなければ Windows 認証です。SQL 認証なら `/SourceUser:$env:SR_DB_USER /SourcePassword:$env:SR_DB_PASSWORD` を足します（値は環境変数に入れ、コマンドに直接書きません）。
- **SQL Server Agent のジョブは含まれません**（msdb にあるため）。SSMS の「ジョブをスクリプト化」で書き出し、`migration/survey/db/sales/jobs/` に置きます。
- SSMS の「スクリプトの生成」でも書き出せますが、保存形式が Unicode（UTF-16）になることがあります。そのときは下の「UTF-16 を UTF-8 にする」で変換します。

### MySQL・MariaDB

```powershell
mysqldump --no-data --routines --triggers --events --skip-dump-date --default-character-set=utf8mb4 --result-file="migration/survey/db/shop/schema.sql" -u $env:SR_DB_USER -p shop
```

- 出力先は必ず `--result-file` で指定します。Windows PowerShell 5.1 で `>` を使うと UTF-16 になります。
- `--skip-dump-date` で、出力に書き出した日時が入らないようにします。ただし `--no-data` でも `CREATE TABLE` に `AUTO_INCREMENT=<次の番号>` が残るので、動いているデータベースから取り直すと中身が変わります。

### PostgreSQL

```powershell
pg_dump --schema-only --no-owner --encoding=UTF8 --restrict-key=specrelay --file="migration/survey/db/shop/schema.sql" -h localhost -U $env:SR_DB_USER shop
```

- パスワードは入力を求められます（環境変数 `PGPASSWORD` も使えます）。
- `--encoding=UTF8` がないと、データベースの文字コード（EUC_JP など）のまま書き出されます。
- 2025年8月以降の版の pg_dump は、出力に毎回違う `\restrict` の鍵を入れるので、`--restrict-key` で固定します。古い版でこのオプションがないと言われたら、外してください。

### Oracle

`DBMS_METADATA.GET_DDL` で、テーブル・ビュー・パッケージ・トリガー・シーケンスなどの定義を取り出します（SQL Developer や SQLcl から実行できます）。1オブジェクト1ファイルにすると、コンテキストに振り分けやすくなります。

### SQLite

```powershell
sqlite3 app.db ".output migration/survey/db/app/schema.sql" ".schema"
```

### 定義が取れないとき

Access のファイルが失われた、暗号化されたストアドがある、別のサーバーにある、権限がない、といった場合は、`migration/survey/database.md` に、何がないかと理由を書きます。シナリオは、画面と元のシステムの動きから読める範囲で書きます。

## マスタの表のデータ

区分値・メッセージ・メニュー・設定のような表は、中身が振る舞いを決めます。必要なら、人が選んだ小さな表だけ `migration/survey/db/<データベース>/data/<表>.csv` に置けます。個人情報や業務データを含む表は置かないでください。置いたファイルも inventory の対象です。

## UTF-16 を UTF-8 にする

UTF-16 で書き出されたファイルだけを、PowerShell で変換します（Windows PowerShell 5.1 と PowerShell 7 のどちらでも動きます）。

```powershell
$f = Resolve-Path "migration/survey/db/sales/dbo/Procedures/usp_Close.sql"; [IO.File]::WriteAllText($f, [IO.File]::ReadAllText($f, [Text.Encoding]::Unicode))
```

UTF-16 として読み（先頭に BOM があればそれに従います）、BOM なしの UTF-8 で書きます。UTF-16 でないファイル（UTF-8 や Shift_JIS）に使うと文字化けするので、使わないでください。

## テスト用のデータベース

シナリオは、元と新しいシステムの両方で、毎回同じデータから始めます（`bdd.mjs run --reset "<コマンド>"`。シナリオごとに実行の前に動きます）。そのデータベースは**キットが自分で作る専用のもの**です。人や運用の担当に「DEV の戻し方」を聞きません。初期データの投入はどのみち要るので、作るところからキットが持ちます。

### 決まり

- **新しいデータベースを作る。** 名前は英小文字・数字・`_` だけの 63 文字以内で、`_spec_relay` で終わらせます（例：`sales_spec_relay`。PostgreSQL は大文字を小文字に変え、長い名前を切り詰めるため。SQLite や Access のようなファイルは、拡張子を除いた名前）。`approve design` は、design.md「テスト用のデータベース」の名前がこの形でないと通しません。共有の DEV、ほかの人のデータベース、本番には、どちらのシステムもつなぎません。
- **印を入れる。** 作るスクリプトは、作ったときにキットの印（PostgreSQL と SQL Server は `spec_relay` スキーマの表 `spec_relay_owner`、MySQL は同じデータベースの表 `spec_relay_owner`）を入れます。
- **戻すスクリプトは確かめてから消す。** 名前と印を確かめ、どちらかがなければ何もせずに止まります。確かめる SQL は、消す処理と同じトランザクションの先頭にも置きます（スクリプトを書き換えても、印のないデータベースでは消す前に止まります）。空にするのは、印のスキーマ、マイグレーションの履歴の表（`flyway_schema_history`、`__EFMigrationsHistory`、`schema_migrations`、`phinxlog` など）、拡張機能の表を除く全テーブルの行です。空にする・初期データを入れる・連番を初期データの最大値に合わせる、を1つのトランザクションにします（失敗すれば元のまま。MySQL は `TRUNCATE` と DDL が暗黙にコミットするので1つにはできません。失敗したらもう一度戻します）。そのため初期データのファイルには `BEGIN`・`COMMIT` を書きません（例のスクリプトは見つけると止まります）。残す表が空にする表を外部キーで指しているときは、残す表を消さないよう、その表の名前を出して止まります。
- **作るスクリプトは何度実行してもよい。** 作ってあれば戻すだけ。テーブルの定義を変えたときは作り直します（例では `-Recreate`。印のあるデータベースだけを消して作り直す）。同じ名前のデータベースが印なしで中身を持っていれば、ほかの人のものとして止まります（前の実行が途中で止まった空のデータベースだけ続けます）。
- **あるものを使い、無いものだけ作る。** リポジトリに DB を作る・戻す仕組みがあれば（マイグレーションの fresh と seed、フィクスチャのローダー、Docker の初期化スクリプトなど）、作るスクリプトと戻すスクリプトはそれを呼びます。キットが組み立てるのは、無いものだけです。外のコマンドは行き先を自分の設定から決めるので、呼ぶときは次を守ります（下の「リポジトリの仕組みを呼ぶとき」）。
- **テーブルは定義から、初期データはリポジトリから。** テーブルは調査で見つけた DDL やマイグレーションから作り、初期データはリポジトリのシードやデモデータ、調査で置いたマスタの表（`migration/survey/db/<データベース>/data/`）、シナリオに要る最小限のマスタ（`migration/scripts/seed-old.sql` など）から入れます。シナリオごとのデータは、ステップがアダプターで入れます。個人情報や業務データの行は入れません。レビューの HTML は業務の人に配ります。
- **接続先はテストのときだけ向ける。** 設定ファイルの写しか環境変数で、テスト用のデータベースに向けます。パスワードはファイルに書かず環境変数（例：`TEST_DB_PASSWORD`）にします。

元のシステムのスクリプトは移行先の設計で design の analyst が `migration/scripts/` に書き、新しいシステムのものは骨組みの implementer が移行先のフォルダに書きます（マイグレーションの道具があればそれで）。オーケストレーターは、元のシステムの最初の実行の前と、新しいシステムの骨組みの後の最初の実行の前に、それぞれの作るスクリプトを1回実行します。

キットが機械で確かめるのは design.md のデータベース名までです。`--reset` に渡したコマンドが本当に印を確かめるスクリプトかどうかは、`bdd.mjs` は見ません。設計のレビューで、戻すスクリプトが上の決まりどおりかを確かめてください。

### リポジトリの仕組みを呼ぶとき

1. **行き先は一番強い方法で渡す。** コマンドの引数か、そのプロセスの環境変数で、テスト用のデータベースを渡します。設定ファイルの写しだけに頼りません（`.env.testing`、`DATABASE_URL`、プロファイル、`appsettings.{環境}.json`、`pom.xml` の設定などが上書きすることがあります）。
2. **呼ぶ前に確かめる。** 名前と印を確かめます（作るときは、印のないデータベースに中身があれば止まる、という今の決まりのまま）。そのうえで、その仕組みの読むだけのコマンドで、仕組みが実際に向かう先を表示させ、`_spec_relay` のデータベースでなければ止まります（例：`php artisan db:show`、`flyway info`、`dotnet ef dbcontext info`、`rails runner "puts ActiveRecord::Base.connection.current_database"`）。
3. **表より大きいものを消す仕組みは呼ばない。** データベースやスキーマごと消すもの、Docker のボリュームを消すもの（`flyway clean`、`rails db:drop`・`db:reset`、EF の `EnsureDeleted`、`docker compose down -v`、`DROP DATABASE`・`DROP SCHEMA` を含む初期化スクリプト）は呼びません。中の SQL だけを使います。
4. **呼んだ後に印を戻す。** 表をすべて消して作り直す仕組み（`migrate:fresh` など）は印の表も消すので、呼んだ後に（失敗しても）印を入れ直します。2 で行き先を確かめているので、ほかのデータベースに印が付くことはありません。マイグレーションの履歴の表は、その仕組みが作り直してかまいません。
5. **1つのトランザクションにはならない。** 外のコマンドが途中で失敗すると、データベースは途中の状態で残ります。もう一度戻せば元に戻ります。
6. **できれば専用のユーザーで。** テスト用のデータベースにだけ権限のある DB ユーザーで呼ぶと、行き先を間違えても何も消せません。人が許した DEV サーバーに作るときは、これを必須にします。
7. **行き先を変えられない仕組みは呼ばない。** データベース名が書き込まれているもの、共有の DEV に向くものは、中の SQL だけを使います。使う SQL に `\c`・`\connect`・`USE`・`CREATE DATABASE`・`DROP DATABASE`・`DROP SCHEMA`・`BEGIN`・`COMMIT` があれば、取り除くか、使いません（例のスクリプトは見つけると止まります）。

### どこに作るか

調査のあとの質問で、どこに作ってよいかだけを聞きます。推奨は次の順です。

1. リポジトリにある DB の定義（`docker-compose.yml`、dev container など）を、すでに動かせる環境があるときだけ使います。キットは Docker を既定にしません。Docker Desktop は、従業員が 250 人を超えるか年間売上が 1,000 万ドルを超える組織では有料の契約が要ります（[Docker の規約](https://docs.docker.com/subscription/desktop-license/)）。契約がなければ、WSL に入れた Docker Engine や Podman でも同じ定義を動かせます。
2. この PC の DB サーバー（PostgreSQL・MySQL の Windows 版インストーラー、SQL Server Express や LocalDB など、追加の費用なしで動くもの）。Express と LocalDB には SQL Server Agent がないので、ジョブそのものはそこでは動かせません。
3. 人が許した DEV サーバー。そこに**新しい**データベースを作るだけで、すでにあるものは空にしません。

### 例（PostgreSQL・SQL Server・MySQL と PowerShell）

キットの `templates/test-db/` に、製品ごとの例があります（Windows PowerShell 5.1 と PowerShell 7）。`db-common.ps1`・`create-old-db.ps1`・`reset-old.ps1` を `migration/scripts/` に写し、`db-common.ps1` の先頭の値（データベース名、テーブルの作り方、初期データ、空にしない表）を書き換えます。パスはリポジトリの根からで、根は `git` で探します（新しいシステムのフォルダーに置いても同じ）。日本語を含むので BOM つき UTF-8 のまま保存してください（Windows PowerShell 5.1 は BOM のない UTF-8 を Shift_JIS として読みます）。パスワードはファイルに書かず、環境変数に入れます。

どの例も同じ安全設計です。名前が `_spec_relay` で終わること、印（`spec_relay_owner`）があることを、消す前に確かめます。印のない同名のデータベースに中身があれば、ほかの人のものとして何もせずに止まります。`-Recreate` は印のあるデータベースだけを消します。初期データと DDL のファイルに、ほかのデータベースへ移る文（`\c`・`USE`）やデータベース・スキーマごと消す文、権限やサーバー設定を変える文、クライアントの命令（sqlcmd の `:connect`、mysql の `source`・`connect`・`\r`・`\u` など）、ファイルの中のトランザクションがあれば、実行前に止まります。残す表が空にする表を外部キーで指していれば、その表の名前を出して止まります。

ただし、SQL ファイルの静的検査は誤りや混入を早く見つけるための補助であり、敵対的な SQL に対する境界ではありません。たとえば `ほかのデータベース.dbo.表` のように名前でほかのデータベースを指す文や、`EXEC('…')` の中の文は見つけません。DDL・初期データを実行するときは、対象の `_spec_relay` データベースだけに権限を絞った**最小権限の専用ユーザー**を使ってください（管理者や共有サーバー全体へ届くユーザーは使わない）。

| 製品 | 例の場所と前提 | 接続（環境変数） | 戻し方と製品ごとの注意 |
|---|---|---|---|
| PostgreSQL 10 以上 | `templates/test-db/postgresql/`、`psql` が PATH にあること | `TEST_DB_HOST`・`TEST_DB_PORT`（省略時 5432）・`TEST_DB_USER`・`TEST_DB_PASSWORD` | UTF8 で作り、サーバーの既定が違えば止まります。印は `spec_relay` スキーマの表。空にする・初期データ・連番を1つのトランザクションで戻します |
| SQL Server 2017 以上 | `templates/test-db/sqlserver/`、`sqlcmd`（Microsoft Command Line Utilities）が PATH にあること | `TEST_DB_SERVER`（例：`localhost\SQLEXPRESS`、`(localdb)\MSSQLLocalDB`、`localhost,1433`）。`TEST_DB_USER` があれば SQL 認証（`TEST_DB_PASSWORD` も要る）、なければ Windows 認証 | 照合順序 `Japanese_CI_AS`（`db-common.ps1` の `$Collation`）で作ります。SQL ファイルは UTF-8（SSMS の UTF-16 は上の手順で変換し、先頭の `USE [データベース]` は取り除きます）。印は `spec_relay` スキーマの表。外部キーがあると `TRUNCATE` できないので、全テーブルの制約とトリガーを先に止めてから全テーブルを `DELETE` し、初期データのあと有効だった制約だけ制約単位で戻します（もともと止まっていた制約・トリガーは止まったまま、検証せずに戻します）。ID 列は `DBCC CHECKIDENT` で採番を戻します（`sys.identity_columns.last_value` が `NULL` の未挿入テーブルは `RESEED` しません）。空にする・初期データ・採番・制約を1つのトランザクションで戻します。`sqlcmd -i` は複数ファイルをカンマ区切りで渡すため、**パスにカンマ（`,`）を含められません**（例のスクリプトは事前に止まります）。複数ファイルの間には `GO` だけの一時ファイルを挟み、同じ接続・同じトランザクションのままバッチを分けます。テンポラル表（システムバージョン管理）は名前を出して止まります（`$Keep` に入れるか別に扱います）。メモリ最適化表の採番と、シーケンス（`CREATE SEQUENCE`）は戻しません。`sqlcmd -C` で自己署名証明書を信頼するので、テスト用のサーバーにだけ向けてください |
| MySQL 8.0 以上 | `templates/test-db/mysql/`、`mysql` が PATH にあること | `TEST_DB_HOST`・`TEST_DB_PORT`（省略時 3306）・`TEST_DB_USER`・`TEST_DB_PASSWORD` | `utf8mb4` で作ります。印は同じデータベースの表 `spec_relay_owner`（`BASE TABLE` のみ）。`set foreign_key_checks = 0;` のあと各テーブルを `TRUNCATE` します（`AUTO_INCREMENT` は最初に戻り、初期データが id を直に入れれば採番はその先へ進みます）。`TRUNCATE` と DDL は暗黙にコミットするので1つのトランザクションにはできません。途中で失敗したら、もう一度戻してください。テーブル作成の途中で失敗すると印のないまま残るので、直したらデータベースを人が消してやり直します。SQL ファイルは PowerShell のパイプを通さず、ファイルから直接クライアントに読ませます（パイプは日本語を `?` に変えることがあります）。初期データのファイルはファイルごとに別の接続で、外部キーの確認が有効なまま流れます。親の表の行を子の表より先に入れる順に書くか、ファイルの先頭で `set foreign_key_checks = 0;`、末尾で `= 1;` にしてください（SQL Server の例は、最後にまとめて確かめます）。**`MYSQL_PWD` は同じ PC 上の他ユーザーやプロセスから参照されるリスクがあり、MySQL 公式でも非推奨です**（例のスクリプトは呼び出し中だけ一時設定し `finally` で復元・削除します）。共有環境やより安全な運用では、`mysql_config_editor` の `--login-path` やアクセス権を絞ったオプションファイルを使ってください |

design.md の書き方の例：

| 項目 | 元のシステム |
|---|---|
| 作るスクリプト | `powershell -NoProfile -ExecutionPolicy Bypass -File migration/scripts/create-old-db.ps1`（定義を変えたら `-Recreate`） |
| 戻すスクリプト（`--reset`） | `& ./migration/scripts/reset-old.ps1` |

`--reset` のコマンドは、Windows ではキットが `-ExecutionPolicy Bypass` つきの PowerShell で動かすので、PC の設定は変えずに済みます。

### まだ実機で確かめていないこと（SQL Server・MySQL）

**SQL Server の例は、追加した時点では実データベースで実行確認していません。** MySQL の例は、Linux の PowerShell 7 と MySQL 8.0 で下の任意実行テストが通ることを確かめました（Windows PowerShell 5.1 と Windows 版の MySQL ではまだです）。SQL Server で確かめたのは、ファイルの形（BOM、PowerShell 5.1 で使えない構文がないこと、印の確認が空にする処理より前にあること、危ない文の拒否が書かれていること）をテストで見る所までです。検証済みとは書かないでください。MariaDB も未確認です（`mysql` クライアントと `utf8mb4_unicode_ci` は共通でも、動きは確かめていません）。PostgreSQL の例には、実サーバー向けの任意実行テストがあります（下の手順の `SPEC_RELAY_TEST_DB_REAL=1`）。

検証の手順です。捨ててよいサーバー（この PC の SQL Server Express・LocalDB、ローカルの MySQL など）で、本番や共有の DEV では試さないでください。テストは `kittest_<ランダム>_spec_relay` という名前のデータベースを作って消します。

```powershell
# SQL Server（pwsh と sqlcmd が要る。Windows 認証なら TEST_DB_USER は消しておく）
$env:SPEC_RELAY_TEST_DB_REAL_SQLSERVER = '1'
$env:TEST_DB_SERVER = 'localhost\SQLEXPRESS'
node --test tests/kit.test.mjs

# MySQL（pwsh と mysql が要る）
$env:SPEC_RELAY_TEST_DB_REAL_MYSQL = '1'
$env:TEST_DB_HOST = 'localhost'; $env:TEST_DB_USER = 'root'; $env:TEST_DB_PASSWORD = '（環境変数に入れる）'
node --test tests/kit.test.mjs
```

このテストで確かめること：SQL Server の定義の書き出し・印と履歴表の除外・自己比較で差が出ないこと、作る・戻す、日本語の初期データ、マイグレーション履歴の表が残ること、採番が初期データの続きになること（SQL Server は空の表の最初の値も）、親子外部キーのある表の戻し・無効制約と未信頼制約の保持・`GO` のない複数 DDL ファイルの分割（SQL Server）、残す表や別データベースの表が空にする表を指すと止まること（MySQL は別データベースからの参照も含む）、`USE` や条件付きコメント内 `USE` などの危ない SQL が拒否され文字列リテラル内の `\u` 等は誤検知しないこと、印のない同名データベースを消さずに止まること、`-Recreate`。実プロジェクトで使う前に、写したスクリプトを design.md の値に合わせ、まず捨ててよい名前のデータベースで同じことを確かめてください。うまくいかない所があれば、この文書の「まだ実機で確かめていないこと」を直す材料になります。

### ほかの製品

形は同じです（名前を確かめる、印を確かめる、履歴の表を残して空にする、初期データを入れる、採番を戻す）。

| 製品 | 印があるか | 空にするときの注意 |
|---|---|---|
| SQLite・Access（ファイル） | 拡張子を除いたファイル名が `_spec_relay` で終わり、`spec_relay_owner` 表がある | 作ったときのファイルを `*_spec_relay.seed.*` として残し、システムを止めてから上書きで写します。SQLite は同じ名前の `-wal`・`-shm` ファイルも消します |

## まだないこと

- 新旧のデータの変化は、アダプターの `snapshot()` で記録して `compare` で比べます（[BDD.md](BDD.md)）。どの列を比べるかはアダプターが決めるので、`snapshot()` のないアダプターでは比べません。
