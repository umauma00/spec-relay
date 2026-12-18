# テスト用のデータベースの共通部分（spec-relay の例、PostgreSQL）。create-old-db.ps1 と reset-old.ps1 が読み込む。
# 移行するリポジトリの migration/scripts/ に写し、下の3つの値を design.md「テスト用のデータベース」に合わせて書き換える。
# Windows PowerShell 5.1 と PowerShell 7 で動く（日本語を含むので BOM つき UTF-8 で保存する）。SQL に " を書かない（5.1 は引数の " を正しく渡せない）。
# 接続は環境変数 TEST_DB_HOST・TEST_DB_PORT（省略時 5432）・TEST_DB_USER・TEST_DB_PASSWORD（値はファイルに書かない）。
$ErrorActionPreference = 'Stop'
$Db = 'sales_spec_relay'                                 # _spec_relay で終わる新しいデータベース
$Ddl = @('db/schema.sql')                                # テーブルの作り方（リポジトリの根からのパス、順に）
$Seed = @('db/demo-data.sql', 'migration/scripts/seed-old.sql')  # 初期データ（順に）

if ($Db -notmatch '^[a-z0-9_]+_spec_relay$') { throw "データベース名 $Db は、英小文字・数字・_ だけで _spec_relay で終わる名前にしてください" }
$env:PGPASSWORD = $env:TEST_DB_PASSWORD
$env:PGOPTIONS = '-c client_min_messages=warning'
$env:PGCLIENTENCODING = 'UTF8'                           # SQL ファイルが Shift_JIS なら 'SJIS'
$port = $env:TEST_DB_PORT; if (-not $port) { $port = '5432' }
$Root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path

function Invoke-Psql([string]$Database, [string[]]$Arguments) {
  $out = & psql -h $env:TEST_DB_HOST -p $port -U $env:TEST_DB_USER -d $Database -v ON_ERROR_STOP=1 -X -q -t -A @Arguments
  if ($LASTEXITCODE -ne 0) { throw "psql が失敗しました（$Database）" }
  $out
}
function Test-Mark {
  [bool](Invoke-Psql $Db @('-c', "select 1 from information_schema.tables where table_schema = 'spec_relay' and table_name = 'spec_relay_owner'"))
}
function Get-Files([string[]]$Paths) {
  $list = @()
  foreach ($p in $Paths) { $list += @('-f', (Join-Path $Root $p)) }
  $list
}
