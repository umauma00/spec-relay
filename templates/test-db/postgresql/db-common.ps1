# テスト用のデータベースの共通部分（spec-relay の例、PostgreSQL 10 以上）。create-old-db.ps1 と reset-old.ps1 が読み込む。
# 移行するリポジトリの migration/scripts/ に写し、下の値を design.md「テスト用のデータベース」に合わせて書き換える。
# Windows PowerShell 5.1 と PowerShell 7 で動く（日本語を含むので BOM つき UTF-8 で保存する）。SQL に " を書かない（5.1 は引数の " を正しく渡せない）。
# 接続は環境変数 TEST_DB_HOST・TEST_DB_PORT（省略時 5432）・TEST_DB_USER・TEST_DB_PASSWORD（値はファイルに書かない。pgpass を使うなら空でよい）。
$ErrorActionPreference = 'Stop'
# git の出すパスや表の名前など、日本語の出力を文字化けさせない。
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
$Db = 'sales_spec_relay'                                 # _spec_relay で終わる新しいデータベース（英小文字・数字・_）
$Ddl = @('db/schema.sql')                                # テーブルの作り方（リポジトリの根からのパス、順に）
$Seed = @('db/demo-data.sql', 'migration/scripts/seed-old.sql')  # 初期データ（順に）
# 戻すときに空にしない表（マイグレーションの履歴など）。拡張機能の表（PostGIS の spatial_ref_sys など）は自動で除く。
# 名前は大文字・小文字まで同じに書く。
$Keep = @('flyway_schema_history', 'schema_version', '__EFMigrationsHistory', '__MigrationHistory', 'databasechangelog', 'databasechangeloglock',
  'schema_migrations', 'ar_internal_metadata', 'alembic_version', 'django_migrations', 'doctrine_migration_versions', 'phinxlog', 'migrations',
  'knex_migrations', 'knex_migrations_lock', 'SequelizeMeta', '_prisma_migrations', 'SchemaVersions', 'goose_db_version')

if ($Db -cnotmatch '^[a-z0-9][a-z0-9_]*_spec_relay$' -or $Db.Length -gt 63) { throw "データベース名 $Db は、英小文字・数字・_ だけの 63 文字以内で、_spec_relay で終わる名前にしてください" }
foreach ($k in $Keep) { if ($k -notmatch '^[A-Za-z0-9_]+$') { throw "空にしない表の名前 $k に使えない文字があります" } }
$KeepList = (@("''") + ($Keep | ForEach-Object { "'$_'" })) -join ', '
foreach ($v in 'TEST_DB_HOST', 'TEST_DB_USER') {
  if (-not [Environment]::GetEnvironmentVariable($v)) { throw "環境変数 $v がありません（テスト用のデータベースへの接続に使います）" }
}
if ($env:TEST_DB_PASSWORD) { $env:PGPASSWORD = $env:TEST_DB_PASSWORD }
$env:PGCLIENTENCODING = 'UTF8'                           # SQL ファイルが Shift_JIS なら 'SJIS'
$port = $env:TEST_DB_PORT; if (-not $port) { $port = '5432' }
# Ddl と Seed のパスの基準（リポジトリの根）。git がなければ、このファイルの2つ上（migration/scripts/ に置いたとき）。
$Root = $null
try { $Root = (& git -C $PSScriptRoot rev-parse --show-toplevel 2>$null) } catch { }
if ($LASTEXITCODE -ne 0 -or -not $Root) { $Root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path }

# 名前と印をデータベースの中で確かめる SQL。消す処理と同じトランザクションの先頭に置く。
$Guard = @'
do $$
begin
  if current_database() !~ '^[a-z0-9][a-z0-9_]*_spec_relay$' or to_regclass('spec_relay.spec_relay_owner') is null then
    raise exception 'not a spec-relay test database: %', current_database();
  end if;
end
$$
'@

function Invoke-Psql([string]$Database, [string[]]$Arguments) {
  # psql の警告が標準エラーに出ても止めない（Windows PowerShell 5.1 はそれをエラーにすることがある）。成否は終了コードで見る。
  $ErrorActionPreference = 'Continue'
  $out = & psql -h $env:TEST_DB_HOST -p $port -U $env:TEST_DB_USER -d $Database -w -v ON_ERROR_STOP=1 -X -q -t -A -c 'set client_min_messages = warning' @Arguments
  if ($LASTEXITCODE -ne 0) { throw "psql が失敗しました（$Database）" }
  $out
}
function Test-Mark {
  [bool](Invoke-Psql $Db @('-c', "select 1 where to_regclass('spec_relay.spec_relay_owner') is not null"))
}
function Get-Files([string[]]$Paths) {
  $list = @()
  foreach ($p in $Paths) {
    $file = Join-Path $Root $p
    # 戻す処理は1つのトランザクションにまとめるので、ファイルの中で BEGIN・COMMIT をしない（すると途中までが確定してしまう）。
    if (Select-String -Path $file -Pattern '^\s*(begin|commit|rollback|start\s+transaction)\s*;' -Quiet) { throw "$p に BEGIN・COMMIT があります。取り除いてください（キットが1つのトランザクションにまとめます）" }
    # ほかのデータベースへ移る文や、データベース・スキーマごと消す文があれば使わない。
    if (Select-String -Path $file -Pattern '^\s*(\\c(onnect)?\s|use\s|(create|drop)\s+database\b|drop\s+schema\b)' -Quiet) { throw "$p に \c・USE・CREATE/DROP DATABASE・DROP SCHEMA があります。テスト用のデータベースの外に届くので、取り除いてください" }
    $list += @('-f', $file)
  }
  $list
}
