# データベースの扱い

古いシステムは、ロジックの一部をデータベースの中に持っていることがよくあります（ストアドプロシージャ・トリガー・ビュー・制約や既定値・定期ジョブ）。シナリオは画面とデータの結果で振る舞いを確かめるので、データベースの中のロジックも、シナリオが通るかどうかで確かめられます。

| 工程 | データベースについてやること |
|---|---|
| 1. 調査 | 使っているデータベースと、その定義（DDL）がどこにあるかを `migration/survey/database.md` に書きます。リポジトリに定義がなければ、人が書き出して `migration/survey/db/<データベース>/` に置きます（下の「定義を書き出す」） |
| 2. 移行先の設計 | `migration/design.md` の「データベース」で、名前を合わせる決まりと例外、DB の中のロジックを残すか移すか、「テスト用のデータベース」で、キットが作る専用のデータベースと、その作り方・戻し方（`--reset`）を決めます |
| 3〜4. シナリオ | データを確かめるステップは、保存された行を `adapters/old.mjs` の関数で読み、`evidence.table` で証拠に残します。実行の前に毎回 `--reset` でテストデータを戻します |
| 6. 新しいシステム | 同じ名前の関数を `adapters/new.mjs` に書き、新しいシステムの行を読みます。名前を合わせていれば、ほとんど同じ関数になります |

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
- 名前は引用符・角かっこ・スキーマ名・大文字小文字を除いて比べます。型は比べません。
- 読めないもの（`CREATE TABLE ... AS SELECT`、`LIKE`、SQL Server の `sp_rename`）は「Note」で知らせます。その表は design.md に書きます。元の DDL から1つも表が読めないときは、比べずに止まります。
- 元にあって新にないテーブルとカラム、新にだけあるもの、カラムの数の違いを挙げます。design.md の表の1列目に `` `テーブル` `` か `` `テーブル.カラム` `` と書いたものは「なくしてよい」、2列目に書いたものは「足してよい」として通します。カラムは必ずテーブル名を付けます（`` `tax` `` だけでは、どのテーブルのカラムも許しません）。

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
- **戻すスクリプトは確かめてから消す。** 名前と印を確かめ、どちらかがなければ何もせずに止まります。確かめる SQL は、消す処理と同じトランザクションの先頭にも置きます（スクリプトを書き換えても、印のないデータベースでは消す前に止まります）。空にするのは、印のスキーマ、マイグレーションの履歴の表（`flyway_schema_history`、`__EFMigrationsHistory`、`schema_migrations`、`phinxlog` など）、拡張機能の表を除く全テーブルの行です。空にする・初期データを入れる・連番を初期データの最大値に合わせる、を1つのトランザクションにします（失敗すれば元のまま）。そのため初期データのファイルには `BEGIN`・`COMMIT` を書きません（例のスクリプトは見つけると止まります）。残す表が空にする表を外部キーで指しているときは、残す表を消さないよう、その表の名前を出して止まります。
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

### 例（PostgreSQL と PowerShell）

キットの `templates/test-db/postgresql/` に、そのまま動く例があります（PostgreSQL 10 以上、Windows PowerShell 5.1 と PowerShell 7、`psql` が PATH にあること）。`db-common.ps1`・`create-old-db.ps1`・`reset-old.ps1` を `migration/scripts/` に写し、`db-common.ps1` の先頭の値（データベース名、テーブルの作り方、初期データ、空にしない表）を書き換えます。パスはリポジトリの根からで、根は `git` で探します（新しいシステムのフォルダーに置いても同じ）。データベースは UTF8 で作り、サーバーの既定が違えば止まります。日本語を含むので BOM つき UTF-8 のまま保存してください（Windows PowerShell 5.1 は BOM のない UTF-8 を Shift_JIS として読みます）。接続は環境変数 `TEST_DB_HOST`・`TEST_DB_PORT`・`TEST_DB_USER`・`TEST_DB_PASSWORD` です。

design.md の書き方の例：

| 項目 | 元のシステム |
|---|---|
| 作るスクリプト | `powershell -NoProfile -ExecutionPolicy Bypass -File migration/scripts/create-old-db.ps1`（定義を変えたら `-Recreate`） |
| 戻すスクリプト（`--reset`） | `& ./migration/scripts/reset-old.ps1` |

`--reset` のコマンドは、Windows ではキットが `-ExecutionPolicy Bypass` つきの PowerShell で動かすので、PC の設定は変えずに済みます。

### ほかの製品

形は同じです（名前を確かめる、印を確かめる、履歴の表を残して空にする、初期データを入れる、採番を戻す）。製品ごとの違い：

| 製品 | 印があるか | 空にするときの注意 |
|---|---|---|
| MySQL・MariaDB | `select 1 from information_schema.tables where table_schema = database() and table_schema = 'sales_spec_relay' and table_name = 'spec_relay_owner'` | `truncate` は暗黙にコミットするので、1つのトランザクションにはできません（途中で失敗したら、もう一度戻す）。`set foreign_key_checks = 0;` のあと各テーブルを `truncate`、最後に `= 1`。SQL ファイルは `mysql --default-character-set=utf8mb4 -e "source seed.sql"` で流します（Windows PowerShell 5.1 のパイプは日本語を `?` に変えることがあります） |
| SQL Server | `select 1 from sys.tables t join sys.schemas s on s.schema_id = t.schema_id where db_name() = 'sales_spec_relay' and s.name = 'spec_relay' and t.name = 'spec_relay_owner'` | 外部キーがあると `truncate` できないので、各テーブルで `alter table … nocheck constraint all`、`delete from …`、最後に `alter table … with check check constraint all`。ID 列は `dbcc checkident` で採番を戻します（一度も行が入っていない表では、次の値が 1 ではなく reseed の値になります）。テンポラル表やメモリ最適化表は別に扱います |
| SQLite・Access（ファイル） | 拡張子を除いたファイル名が `_spec_relay` で終わり、`spec_relay_owner` 表がある | 作ったときのファイルを `*_spec_relay.seed.*` として残し、システムを止めてから上書きで写します。SQLite は同じ名前の `-wal`・`-shm` ファイルも消します |

## まだないこと

- 新旧のデータの変化は、アダプターの `snapshot()` で記録して `compare` で比べます（[BDD.md](BDD.md)）。どの列を比べるかはアダプターが決めるので、`snapshot()` のないアダプターでは比べません。
