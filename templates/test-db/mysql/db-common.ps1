# テスト用のデータベースの共通部分（spec-relay の例、MySQL 8.0 以上）。create-old-db.ps1 と reset-old.ps1 が読み込む。
# 移行するリポジトリの migration/scripts/ に写し、下の値を design.md「テスト用のデータベース」に合わせて書き換える。
# Windows PowerShell 5.1 と PowerShell 7 で動く（日本語を含むので BOM つき UTF-8 で保存する）。SQL に " を書かない（5.1 は引数の " を正しく渡せない）。
# 接続は環境変数 TEST_DB_HOST・TEST_DB_PORT（省略時 3306）・TEST_DB_USER・TEST_DB_PASSWORD（値はファイルに書かない）。
# mysql（MySQL のコマンドラインクライアント）が PATH にあること。SQL ファイルは UTF-8 で保存する。
$ErrorActionPreference = 'Stop'
# 表の名前など、日本語の出力を文字化けさせない（クライアントの出力は UTF-8）。
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
$Db = 'sales_spec_relay'                                 # _spec_relay で終わる新しいデータベース（英小文字・数字・_）
$Ddl = @('db/schema.sql')                                # テーブルの作り方（リポジトリの根からのパス、順に）
$Seed = @('db/demo-data.sql', 'migration/scripts/seed-old.sql')  # 初期データ（順に）
$Collation = 'utf8mb4_unicode_ci'                        # 作るときの照合順序（文字コードは utf8mb4）
# 戻すときに空にしない表（マイグレーションの履歴など）。名前は大文字・小文字まで同じに書く。
$Keep = @('flyway_schema_history', 'schema_version', '__EFMigrationsHistory', '__MigrationHistory', 'databasechangelog', 'databasechangeloglock',
  'schema_migrations', 'ar_internal_metadata', 'alembic_version', 'django_migrations', 'doctrine_migration_versions', 'phinxlog', 'migrations',
  'knex_migrations', 'knex_migrations_lock', 'SequelizeMeta', '_prisma_migrations', 'SchemaVersions', 'goose_db_version')

if ($Db -cnotmatch '^[a-z0-9][a-z0-9_]*_spec_relay$' -or $Db.Length -gt 63) { throw "データベース名 $Db は、英小文字・数字・_ だけの 63 文字以内で、_spec_relay で終わる名前にしてください" }
foreach ($k in $Keep) { if ($k -notmatch '^[A-Za-z0-9_]+$') { throw "空にしない表の名前 $k に使えない文字があります" } }
if ($Collation -notmatch '^[A-Za-z0-9_]+$') { throw "照合順序 $Collation に使えない文字があります" }
$KeepList = (@("''") + ($Keep | ForEach-Object { "'$_'" })) -join ', '
foreach ($v in 'TEST_DB_HOST', 'TEST_DB_USER') {
  if (-not [Environment]::GetEnvironmentVariable($v)) { throw "環境変数 $v がありません（テスト用のデータベースへの接続に使います）" }
}
if ($env:TEST_DB_PASSWORD) { $env:MYSQL_PWD = $env:TEST_DB_PASSWORD }
$port = $env:TEST_DB_PORT; if (-not $port) { $port = '3306' }
if ($port -notmatch '^[0-9]+$') { throw "TEST_DB_PORT $port は数字で書いてください" }
if (-not (Get-Command mysql -ErrorAction SilentlyContinue)) { throw 'mysql が PATH にありません（MySQL のコマンドラインクライアントを入れてください）' }
# Ddl と Seed のパスの基準（リポジトリの根）。git がなければ、このファイルの2つ上（migration/scripts/ に置いたとき）。
$Root = $null
try { $Root = (& git -C $PSScriptRoot rev-parse --show-toplevel 2>$null) } catch { }
if ($LASTEXITCODE -ne 0 -or -not $Root) { $Root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path }

# 接続の引数（パスワードは環境変数 MYSQL_PWD で渡すので、引数には出ない）。
function Get-KitMysqlArgs([string]$Database) {
  $mysqlArgs = @("--host=$env:TEST_DB_HOST", "--port=$port", "--user=$env:TEST_DB_USER", '--default-character-set=utf8mb4')
  if ($Database) { $mysqlArgs += "--database=$Database" }
  $mysqlArgs
}
function Invoke-KitMysql([string]$Database, [string]$Sql) {
  # mysql の警告が標準エラーに出ても止めない（Windows PowerShell 5.1 はそれをエラーにすることがある）。成否は終了コードで見る。
  $ErrorActionPreference = 'Continue'
  $out = & mysql @(Get-KitMysqlArgs $Database) --batch --skip-column-names --raw -e $Sql
  if ($LASTEXITCODE -ne 0) { throw "mysql が失敗しました（$Database）" }
  $out
}
# 1つの値を読む（空行は除く）。なければ $null。$Database が空ならサーバー全体への問い合わせ。
function Get-KitScalar([string]$Database, [string]$Sql) {
  $lines = @(Invoke-KitMysql $Database $Sql | ForEach-Object { "$_".Trim() } | Where-Object { $_ })
  if ($lines.Count) { $lines[0] } else { $null }
}
# SQL ファイルをそのまま流す。PowerShell のパイプは日本語を ? に変えることがあるので、ファイルから直接読ませる。
function Invoke-KitMysqlFile([string]$Database, [string]$File) {
  $mysql = (Get-Command mysql).Source
  $quoted = (Get-KitMysqlArgs $Database | ForEach-Object { '"' + ($_ -replace '"', '\"') + '"' }) -join ' '
  $outFile = [IO.Path]::Combine([IO.Path]::GetTempPath(), 'spec-relay-' + [Guid]::NewGuid().ToString('N') + '.out')
  $errFile = "$outFile.err"
  try {
    $p = Start-Process -FilePath $mysql -ArgumentList $quoted -RedirectStandardInput $File -RedirectStandardOutput $outFile -RedirectStandardError $errFile -Wait -PassThru -NoNewWindow
    $p.WaitForExit()
    if ($p.ExitCode -ne 0) {
      $detail = ''
      if (Test-Path -LiteralPath $errFile) { $detail = (Get-Content -LiteralPath $errFile -Raw -Encoding UTF8 -ErrorAction SilentlyContinue) }
      throw "mysql が失敗しました（$Database、$File）。$detail"
    }
  } finally {
    Remove-Item -LiteralPath $outFile, $errFile -Force -ErrorAction SilentlyContinue
  }
}
function Test-DatabaseExists {
  [bool](Get-KitScalar '' "select 1 from information_schema.schemata where schema_name = '$Db'")
}
function Test-Mark {
  [bool](Get-KitScalar $Db "select 1 from information_schema.tables where table_schema = database() and table_schema = '$Db' and table_name = 'spec_relay_owner'")
}
function Get-Files([string[]]$Paths) {
  $list = @()
  foreach ($p in $Paths) {
    $file = Join-Path $Root $p
    if (-not (Test-Path -LiteralPath $file)) { throw "$p がありません（リポジトリの根 $Root からのパスで書いてください）" }
    # ファイルの中でトランザクションを始めない（戻す処理は1つのトランザクションにはならないので、
    # 途中までが確定した状態をファイル側で作らない。ストアドプロシージャの BEGIN...END はよい）。
    if (Select-String -LiteralPath $file -Pattern '^\s*(begin\s*;|start\s+transaction\b|commit\s*;|rollback\s*;)' -Quiet) { throw "$p に BEGIN;・START TRANSACTION・COMMIT;・ROLLBACK; があります。取り除いてください" }
    # ほかのデータベースへ移る文、データベースごと消す文、利用者や権限を変える文、mysql の命令（source・\! など）があれば使わない。
    if (Select-String -LiteralPath $file -Pattern '(^|;)\s*(use\s|create\s+(database|schema)\b|drop\s+(database|schema)\b|alter\s+(database|schema)\b|grant\b|revoke\b|create\s+user\b|drop\s+user\b|alter\s+user\b|set\s+global\b)' -Quiet) { throw "$p に USE・CREATE/DROP/ALTER DATABASE・GRANT・CREATE/DROP/ALTER USER・SET GLOBAL があります。テスト用のデータベースの外に届くので、取り除いてください" }
    if (Select-String -LiteralPath $file -Pattern '^\s*(source\s|\\\.|system\s|\\!|tee\s|pager\s)' -Quiet) { throw "$p に mysql の命令（source・\.・system・\!・tee・pager）があります。取り除いてください" }
    $list += $file
  }
  $list
}
