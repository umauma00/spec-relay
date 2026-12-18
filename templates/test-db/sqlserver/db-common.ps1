# テスト用のデータベースの共通部分（spec-relay の例、SQL Server 2017 以上）。create-old-db.ps1 と reset-old.ps1 が読み込む。
# 移行するリポジトリの migration/scripts/ に写し、下の値を design.md「テスト用のデータベース」に合わせて書き換える。
# Windows PowerShell 5.1 と PowerShell 7 で動く（日本語を含むので BOM つき UTF-8 で保存する）。SQL に " を書かない（5.1 は引数の " を正しく渡せない）。
# 接続は環境変数 TEST_DB_SERVER（例：localhost\SQLEXPRESS、(localdb)\MSSQLLocalDB、localhost,1433）。
# TEST_DB_USER があれば SQL 認証（TEST_DB_PASSWORD も要る。値はファイルに書かない）、なければ Windows 認証。
# sqlcmd（Microsoft Command Line Utilities for SQL Server）が PATH にあること。SQL ファイルは UTF-8 で保存する
# （SSMS の「スクリプトの生成」の UTF-16 は、docs/DATABASE.md の手順で UTF-8 にする）。
$ErrorActionPreference = 'Stop'
# 表の名前など、日本語の出力を文字化けさせない。
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
$Db = 'sales_spec_relay'                                 # _spec_relay で終わる新しいデータベース（英小文字・数字・_）
$Ddl = @('db/schema.sql')                                # テーブルの作り方（リポジトリの根からのパス、順に）
$Seed = @('db/demo-data.sql', 'migration/scripts/seed-old.sql')  # 初期データ（順に）
$Collation = 'Japanese_CI_AS'                            # 作るときの照合順序（varchar に日本語が入るもの。UTF-8 照合順序なら Japanese_X_..._UTF8 など）
# 戻すときに空にしない表（マイグレーションの履歴など）。名前は大文字・小文字まで同じに書く（どのスキーマの表でも名前で残す）。
$Keep = @('flyway_schema_history', 'schema_version', '__EFMigrationsHistory', '__MigrationHistory', 'databasechangelog', 'databasechangeloglock',
  'schema_migrations', 'ar_internal_metadata', 'alembic_version', 'django_migrations', 'doctrine_migration_versions', 'phinxlog', 'migrations',
  'knex_migrations', 'knex_migrations_lock', 'SequelizeMeta', '_prisma_migrations', 'SchemaVersions', 'goose_db_version')

if ($Db -cnotmatch '^[a-z0-9][a-z0-9_]*_spec_relay$' -or $Db.Length -gt 63) { throw "データベース名 $Db は、英小文字・数字・_ だけの 63 文字以内で、_spec_relay で終わる名前にしてください" }
foreach ($k in $Keep) { if ($k -notmatch '^[A-Za-z0-9_]+$') { throw "空にしない表の名前 $k に使えない文字があります" } }
if ($Collation -notmatch '^[A-Za-z0-9_]+$') { throw "照合順序 $Collation に使えない文字があります" }
$KeepList = (@("''") + ($Keep | ForEach-Object { "'$_'" })) -join ', '
if (-not $env:TEST_DB_SERVER) { throw '環境変数 TEST_DB_SERVER がありません（テスト用のデータベースへの接続に使います。例：localhost\SQLEXPRESS）' }
if ($env:TEST_DB_USER -and $null -eq [Environment]::GetEnvironmentVariable('TEST_DB_PASSWORD')) {
  throw 'TEST_DB_USER があるときは TEST_DB_PASSWORD も環境変数に入れてください（値はファイルに書かない）。Windows 認証なら TEST_DB_USER を消してください'
}
if ($null -ne [Environment]::GetEnvironmentVariable('TEST_DB_PASSWORD')) { $env:SQLCMDPASSWORD = $env:TEST_DB_PASSWORD }
if (-not (Get-Command sqlcmd -ErrorAction SilentlyContinue)) { throw 'sqlcmd が PATH にありません（Microsoft Command Line Utilities for SQL Server を入れてください）' }
# Ddl と Seed のパスの基準（リポジトリの根）。git がなければ、このファイルの2つ上（migration/scripts/ に置いたとき）。
$Root = $null
try { $Root = (& git -C $PSScriptRoot rev-parse --show-toplevel 2>$null) } catch { }
if ($LASTEXITCODE -ne 0 -or -not $Root) { $Root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path }

function Invoke-KitSql([string]$Database, [string[]]$Arguments) {
  # sqlcmd の警告が標準エラーに出ても止めない（Windows PowerShell 5.1 はそれをエラーにすることがある）。成否は終了コードで見る。
  # -b：エラーで終了コードを返す。-I：引用符つき識別子を有効に。-C：この PC や DEV の自己署名証明書を信頼する（テスト用だけ）。
  # -f 65001：SQL ファイルは UTF-8。-h -1 -W：見出しなし、末尾の空白なし（値をそのまま読むため）。
  $ErrorActionPreference = 'Continue'
  $auth = @('-E')
  if ($env:TEST_DB_USER) { $auth = @('-U', $env:TEST_DB_USER) }
  $out = & sqlcmd -S $env:TEST_DB_SERVER -d $Database -b -I -C -f 65001 -h -1 -W @auth @Arguments
  if ($LASTEXITCODE -ne 0) { throw "sqlcmd が失敗しました（$Database）" }
  $out
}
# 1つの値を読む（空行は除く）。なければ $null。
function Get-KitScalar([string]$Database, [string]$Sql) {
  $lines = @(Invoke-KitSql $Database @('-Q', "set nocount on; $Sql") | ForEach-Object { "$_".Trim() } | Where-Object { $_ })
  if ($lines.Count) { $lines[0] } else { $null }
}
function Test-DatabaseExists {
  [bool](Get-KitScalar 'master' "select 1 from sys.databases where name = '$Db'")
}
function Test-Mark {
  [bool](Get-KitScalar $Db "select 1 where db_name() = '$Db' and object_id('spec_relay.spec_relay_owner', 'U') is not null")
}
# SQL の文字列を一時ファイルにする（UTF-8、BOM なし）。呼んだ側が消す。
function Write-KitSqlFile([string]$Sql) {
  $file = [IO.Path]::Combine([IO.Path]::GetTempPath(), 'spec-relay-' + [Guid]::NewGuid().ToString('N') + '.sql')
  [IO.File]::WriteAllText($file, $Sql, (New-Object Text.UTF8Encoding($false)))
  $file
}
# ファイルを順に、同じ接続で実行する（トランザクションはファイルの間も続く）。
# パスにカンマがあると sqlcmd の一覧として読めないので、ファイル名にカンマは使わない。
function Invoke-KitSqlFiles([string]$Database, [string[]]$Files) {
  Invoke-KitSql $Database @('-i', ($Files -join ',')) | Out-Null
}
function Get-Files([string[]]$Paths) {
  $list = @()
  foreach ($p in $Paths) {
    $file = Join-Path $Root $p
    if (-not (Test-Path -LiteralPath $file)) { throw "$p がありません（リポジトリの根 $Root からのパスで書いてください）" }
    # 作る・戻す処理は1つのトランザクションにまとめるので、ファイルの中で BEGIN TRANSACTION・COMMIT をしない
    # （すると途中までが確定してしまう。BEGIN...END のブロックはよい）。
    if (Select-String -LiteralPath $file -Pattern '^\s*(begin\s+(tran|transaction|distributed\s+transaction)\b|commit\b|rollback\b)' -Quiet) { throw "$p に BEGIN TRANSACTION・COMMIT・ROLLBACK があります。取り除いてください（キットが1つのトランザクションにまとめます）" }
    # ほかのデータベースへ移る文、データベース・スキーマごと消す文、sqlcmd の命令（:connect・:r・!! など）があれば使わない。
    # SSMS のスクリプトの先頭の USE [データベース] は取り除く（接続先はこのスクリプトが決める）。
    if (Select-String -LiteralPath $file -Pattern '(^|;)\s*(use\s|create\s+database\b|drop\s+database\b|alter\s+database\b|drop\s+schema\b|backup\s+(database|log)\b|restore\s+(database|log)\b|set\s+xact_abort\s+off\b)' -Quiet) { throw "$p に USE・CREATE/DROP/ALTER DATABASE・DROP SCHEMA・BACKUP/RESTORE・SET XACT_ABORT OFF があります。テスト用のデータベースの外に届くので、取り除いてください" }
    if (Select-String -LiteralPath $file -Pattern '^\s*(:|!!)' -Quiet) { throw "$p に sqlcmd の命令（: で始まる行・!!）があります。取り除いてください" }
    $list += $file
  }
  $list
}
