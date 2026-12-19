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
  Invoke-KitMysql '' "drop database ``$Db``" | Out-Null
  $exists = $false
}
if ($exists -and (Test-Mark)) { Write-Host "$Db は作ってあります。初期データに戻します（定義を変えたなら -Recreate）。" }
else {
  if ($exists) {
    # 印がない：前の実行が途中で止まった、中身のないデータベースだけ続ける。中身があれば、ほかの人のものとして触らない。
    $used = Get-KitScalar '' "select (select count(*) from information_schema.tables where table_schema = '$Db') + (select count(*) from information_schema.routines where routine_schema = '$Db') + (select count(*) from information_schema.events where event_schema = '$Db') + (select count(*) from information_schema.triggers where trigger_schema = '$Db')"
    if ([int]$used -ne 0) { throw "$Db はすでにあり、キットの印がありません。ほかのデータベースかもしれないので、何もせずに止めます（前の実行が途中で止まったものなら、人が中身を確かめて消してからもう一度実行してください）。" }
    # 日本語の初期データを入れるので utf8mb4 のデータベースにする（違えば止まる）。
    $charset = Get-KitScalar '' "select default_character_set_name from information_schema.schemata where schema_name = '$Db'"
    if ($charset -ne 'utf8mb4') { throw "$Db の文字コードが $charset です。utf8mb4 のデータベースが要ります（空の $Db を人が消してからもう一度実行してください）" }
  } else {
    Invoke-KitMysql '' "create database ``$Db`` character set utf8mb4 collate $Collation" | Out-Null
  }
  # MySQL の DDL は暗黙にコミットするので、印はテーブルを作り終えてから入れる。
  # 途中で失敗すれば印のないまま残り、次回は中身のあるデータベースとして止まる（人が消してやり直す）。
  try {
    foreach ($file in $ddlFiles) { Invoke-KitMysqlFile $Db $file }
  } catch {
    throw "テーブルの作成に失敗しました。印はまだ入れていないので、直したら $Db を人が消してからもう一度実行してください。$($_.Exception.Message)"
  }
  Invoke-KitMysql $Db "create table spec_relay_owner (created_at datetime not null default current_timestamp, note varchar(200) not null); insert into spec_relay_owner (note) values ('spec-relay test database. safe to delete')" | Out-Null
  Write-Host "$Db を作りました。"
}
& "$PSScriptRoot/reset-old.ps1"
