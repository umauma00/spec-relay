# テスト用のデータベースを作る。何度実行してもよい（作ってあれば戻すだけ）。
# テーブルの定義を変えたときは -Recreate を付ける（印のあるデータベースだけを消して作り直す。先にシステムを止める）。
param([switch]$Recreate)
. "$PSScriptRoot/db-common.ps1"
$exists = Invoke-Psql 'postgres' @('-c', "select 1 from pg_database where datname = '$Db'")
if ($exists -and $Recreate) {
  if (-not (Test-Mark)) { throw "$Db にキットの印がないので、消さずに止めます。" }
  Invoke-Psql 'postgres' @('-c', "drop database $Db") | Out-Null
  $exists = $null
}
if ($exists -and (Test-Mark)) { Write-Host "$Db は作ってあります。初期データに戻します（定義を変えたなら -Recreate）。" }
else {
  if ($exists) {
    # 印がない：前の実行が途中で止まった、表もスキーマもない空のデータベースだけ続ける。中身があれば、ほかの人のものとして触らない。
    $used = Invoke-Psql $Db @('-c', "select count(*) from pg_namespace where nspname not in ('public', 'information_schema') and nspname not like 'pg\_%'")
    $tables = Invoke-Psql $Db @('-c', "select count(*) from pg_class where relnamespace in (select oid from pg_namespace where nspname = 'public')")
    if ([int]$used -ne 0 -or [int]$tables -ne 0) { throw "$Db はすでにあり、キットの印がありません。ほかのデータベースかもしれないので、何もせずに止めます。" }
  } else { Invoke-Psql 'postgres' @('-c', "create database $Db") | Out-Null }
  # 日本語の初期データを入れるので UTF8 のデータベースにする（サーバーの既定が違えば止まる）。
  $encoding = Invoke-Psql $Db @('-c', 'select pg_encoding_to_char(encoding) from pg_database where datname = current_database()')
  if ($encoding -ne 'UTF8') { throw "$Db の文字コードが $encoding です。UTF8 のデータベースが要ります（例：create database $Db template template0 encoding 'UTF8' を、サーバーに合う locale で）" }
  # 印とテーブルを1つのトランザクションで作る（途中で失敗すれば、空のまま残る）。
  $mark = "create schema spec_relay; create table spec_relay.spec_relay_owner (created_at timestamptz not null default now(), note text not null); insert into spec_relay.spec_relay_owner (note) values ('spec-relay test database. safe to delete')"
  Invoke-Psql $Db (@('-1', '-c', $mark) + (Get-Files $Ddl)) | Out-Null
  Write-Host "$Db を作りました。"
}
& "$PSScriptRoot/reset-old.ps1"
