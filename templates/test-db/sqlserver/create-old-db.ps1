# テスト用のデータベースを作る。何度実行してもよい（作ってあれば戻すだけ）。
# テーブルの定義を変えたときは -Recreate を付ける（印のあるデータベースだけを消して作り直す。先にシステムを止める）。
param([switch]$Recreate)
. "$PSScriptRoot/db-common.ps1"
# テーブルの作り方と初期データのファイルは、何かを作る前に確かめる（危ない文があればデータベースを作らない）。
$ddlFiles = @(Get-Files $Ddl)
$null = Get-Files $Seed
$exists = Test-DatabaseExists
if ($exists -and $Recreate) {
  if (-not (Test-Mark)) { throw "$Db にキットの印がないので、消さずに止めます。" }
  # つながっている接続を切ってから消す（印のあるテスト用のデータベースだけ）。
  Invoke-KitSql 'master' @('-Q', "alter database [$Db] set single_user with rollback immediate; drop database [$Db]") | Out-Null
  $exists = $false
}
if ($exists -and (Test-Mark)) { Write-Host "$Db は作ってあります。初期データに戻します（定義を変えたなら -Recreate）。" }
else {
  if ($exists) {
    # 印がない：前の実行が途中で止まった、中身のないデータベースだけ続ける。中身があれば、ほかの人のものとして触らない。
    $used = Get-KitScalar $Db "select (select count(*) from sys.objects where is_ms_shipped = 0 and type in ('U', 'V', 'P', 'PC', 'FN', 'IF', 'TF', 'TR', 'SO', 'SN')) + (select count(*) from sys.schemas where name not in ('dbo', 'guest', 'INFORMATION_SCHEMA', 'sys') and name not like 'db[_]%')"
    if ([int]$used -ne 0) { throw "$Db はすでにあり、キットの印がありません。ほかのデータベースかもしれないので、何もせずに止めます。" }
    # 日本語の初期データを入れるので、照合順序が決めたものと違えば止まる。
    $collation = Get-KitScalar 'master' "select collation_name from sys.databases where name = '$Db'"
    if ($collation -ne $Collation) { throw "$Db の照合順序が $collation です。$Collation のデータベースが要ります（db-common.ps1 の `$Collation を合わせるか、空の $Db を人が消してからもう一度実行してください）" }
  } else {
    Invoke-KitSql 'master' @('-Q', "create database [$Db] collate $Collation") | Out-Null
  }
  # 印とテーブルを1つのトランザクションで作る（途中で失敗すれば、空のまま残る）。
  $begin = Write-KitSqlFile @"
set xact_abort on;
begin transaction;
go
create schema spec_relay;
go
create table spec_relay.spec_relay_owner (created_at datetime2 not null default sysdatetime(), note nvarchar(200) not null);
insert into spec_relay.spec_relay_owner (note) values ('spec-relay test database. safe to delete');
go
"@
  $commit = Write-KitSqlFile 'commit transaction;'
  try {
    Invoke-KitSqlFiles $Db (@($begin) + $ddlFiles + @($commit))
  } finally {
    Remove-Item -LiteralPath $begin, $commit -Force -ErrorAction SilentlyContinue
  }
  Write-Host "$Db を作りました。"
}
& "$PSScriptRoot/reset-old.ps1"
