# テスト用のデータベースを作る。何度実行してもよい（作ってあれば戻すだけ）。
. "$PSScriptRoot/db-common.ps1"
$exists = Invoke-Psql 'postgres' @('-c', "select 1 from pg_database where datname = '$Db'")
if ($exists -and (Test-Mark)) { Write-Host "$Db は作ってあります。初期データに戻します。" }
else {
  if ($exists) {
    # 印がない：前の実行が途中で止まった空のデータベースだけ続ける。中身があれば、ほかの人のものとして触らない。
    $tables = Invoke-Psql $Db @('-c', "select count(*) from pg_tables where schemaname not in ('pg_catalog', 'information_schema')")
    if ([int]$tables -ne 0) { throw "$Db はすでにあり、キットの印がありません。ほかのデータベースかもしれないので、何もせずに止めます。" }
  } else { Invoke-Psql 'postgres' @('-c', "create database $Db") | Out-Null }
  # 印とテーブルを1つのトランザクションで作る（途中で失敗すれば、空のまま残る）。
  $mark = "create schema spec_relay; create table spec_relay.spec_relay_owner (created_at timestamptz not null default now(), note text not null); insert into spec_relay.spec_relay_owner (note) values ('spec-relay test database. safe to delete')"
  Invoke-Psql $Db (@('-1', '-c', $mark) + (Get-Files $Ddl)) | Out-Null
  Write-Host "$Db を作りました。"
}
& "$PSScriptRoot/reset-old.ps1"
