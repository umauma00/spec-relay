# データベースの扱い

古いシステムは、ロジックの一部をデータベースの中に持っていることがよくあります（ストアドプロシージャ・トリガー・ビュー・制約や既定値・定期ジョブ）。シナリオは画面とデータの結果で振る舞いを確かめるので、データベースの中のロジックも、シナリオが通るかどうかで確かめられます。

| 工程 | データベースについてやること |
|---|---|
| 1. 調査 | 使っているデータベースと、その定義（DDL）がどこにあるかを `migration/survey/database.md` に書きます。リポジトリに定義がなければ、人が書き出して `migration/survey/db/<データベース>/` に置きます（下の「定義を書き出す」） |
| 2. 移行先の設計 | `migration/design.md` の「データベース」で、名前を合わせる決まりと例外、DB の中のロジックを残すか移すか、テスト用のデータベースとデータの戻し方（`--reset`）を決めます |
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

シナリオは、元と新しいシステムの両方で、毎回同じデータから始めます（`bdd.mjs run --reset "<コマンド>"`。シナリオごとに実行の前に動きます）。本番のデータベースには、どちらのシステムもつなぎません。

- テスト用のデータベースは、Windows 11 で追加の費用なしに動くもの（SQL Server Express や LocalDB、各製品のインストーラー）を勧めます。ただし Express と LocalDB には SQL Server Agent がないので、ジョブそのものはそこでは動かせません。Docker Desktop は、従業員が 250 人を超えるか年間売上が 1,000 万ドルを超える組織では有料の契約が要るため（[Docker の規約](https://docs.docker.com/subscription/desktop-license/)）、既定にはしていません。
- 個人情報や業務データを含む行を、テストデータやレビューの HTML に入れないでください。レビューの HTML は業務の人に配ります。

## まだないこと

- 新旧のデータの変化は、アダプターの `snapshot()` で記録して `compare` で比べます（[BDD.md](BDD.md)）。どの列を比べるかはアダプターが決めるので、`snapshot()` のないアダプターでは比べません。
