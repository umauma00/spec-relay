# テスト用のデータベースを初期データに戻す（bdd.mjs run old --reset がシナリオごとに呼ぶ）。
. "$PSScriptRoot/db-common.ps1"
if (-not (Test-DatabaseExists)) { throw "$Db がありません。先に create-old-db.ps1 を実行してください。" }
if (-not (Test-Mark)) { throw "$Db にキットの印（spec_relay_owner）がないので、何もせずに止めます。先に create-old-db.ps1 を実行してください。" }
# 初期データのファイルは、空にする前に確かめる（危ない文があれば何も消さない）。
$seedFiles = @(Get-Files $Seed)
# 印の表と空にしない表を除く、すべての表を空にする。TRUNCATE は暗黙にコミットするので、
# 1つのトランザクションにはできない（途中で失敗したら、もう一度戻す）。
$tables = @(Invoke-KitMysql $Db "select table_name from information_schema.tables where table_schema = database() and table_type = 'BASE TABLE' and table_name <> 'spec_relay_owner' and table_name not in ($KeepList) order by table_name" |
  ForEach-Object { "$_".Trim() } | Where-Object { $_ })
# 残す表や別のデータベースの表が空にする表を外部キーで指していれば、参照が宙に浮くので、はっきり止まる。
# 表の名前は SQL に埋め込まず、外部キーの一覧を読んでから PowerShell で比べる（Windows PowerShell 5.1 は
# 引数の日本語を ANSI のコードページで渡すので、日本語の表の名前が SQL の中で一致しなくなる）。
if ($tables.Count) {
  $emptiedSet = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  foreach ($t in $tables) { [void]$emptiedSet.Add($t) }
  $kept = @(Invoke-KitMysql $Db "select table_schema = database(), table_schema, table_name, referenced_table_name from information_schema.key_column_usage where referenced_table_schema = database() and referenced_table_name is not null" |
    ForEach-Object {
      $c = @("$_" -split "`t" | ForEach-Object { $_.Trim() })
      if ($c.Count -ge 4 -and $emptiedSet.Contains($c[3])) {
        if ($c[0] -ne '1') { "$($c[1]).$($c[2])" } elseif (-not $emptiedSet.Contains($c[2]) -and $c[2] -ne 'spec_relay_owner') { $c[2] }
      }
    } | Sort-Object -Unique)
  if ($kept.Count) { throw "空にしない表が、空にする表を外部キーで指しています: $($kept -join ', ')（db-common.ps1 の `$Keep から外すか、参照をなくしてください）" }
}
# 名前と印をデータベースの中でも確かめてから空にする（印がなければ、存在しない表への文で止まる）。
# TRUNCATE で AUTO_INCREMENT は最初に戻り、初期データが id を直に入れれば採番はその先へ進む。
$lines = @(
  "set @spec_relay_ok = (select count(*) from information_schema.tables where table_schema = database() and table_schema = '$Db' and table_type = 'BASE TABLE' and table_name = 'spec_relay_owner');",
  "set @spec_relay_sql = if(@spec_relay_ok = 1, 'select 1', 'select * from ``spec-relay: not a test database``');",
  'prepare spec_relay_guard from @spec_relay_sql;',
  'execute spec_relay_guard;',
  'deallocate prepare spec_relay_guard;',
  'set foreign_key_checks = 0;'
)
foreach ($t in $tables) { $lines += 'truncate table `' + ($t -replace '`', '``') + '`;' }
$lines += 'set foreign_key_checks = 1;'
$emptyFile = [IO.Path]::Combine([IO.Path]::GetTempPath(), 'spec-relay-' + [Guid]::NewGuid().ToString('N') + '.sql')
[IO.File]::WriteAllText($emptyFile, ($lines -join "`n"), (New-Object Text.UTF8Encoding($false)))
try {
  Invoke-KitMysqlFile $Db $emptyFile
} finally {
  Remove-Item -LiteralPath $emptyFile -Force -ErrorAction SilentlyContinue
}
foreach ($file in $seedFiles) { Invoke-KitMysqlFile $Db $file }
