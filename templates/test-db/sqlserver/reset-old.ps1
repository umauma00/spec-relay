# テスト用のデータベースを初期データに戻す（bdd.mjs run old --reset がシナリオごとに呼ぶ）。
. "$PSScriptRoot/db-common.ps1"
if (-not (Test-DatabaseExists)) { throw "$Db がありません。先に create-old-db.ps1 を実行してください。" }
if (-not (Test-Mark)) { throw "$Db にキットの印（spec_relay.spec_relay_owner）がないので、何もせずに止めます。先に create-old-db.ps1 を実行してください。" }
# 初期データのファイルは、空にする前に確かめる（危ない文があれば何も消さない）。
$seedFiles = @(Get-Files $Seed)
# 名前と印をデータベースの中で確かめ、印のスキーマと空にしない表を除くすべての表を空にする。
# 消す処理と同じトランザクションの先頭に置く。外部キーがあると TRUNCATE できないので DELETE を使う。
# 制約とトリガーは、消す間だけ止め、もともと止まっていたものは止まったままに戻す。
$before = @'
set xact_abort on;
set nocount on;
begin transaction;
if db_name() <> 'DBNAME' or object_id('spec_relay.spec_relay_owner', 'U') is null
  throw 50000, 'not a spec-relay test database', 1;
select t.object_id, s.name as schema_name, t.name as table_name
into #spec_relay_emptied
from sys.tables t join sys.schemas s on s.schema_id = t.schema_id
where t.is_ms_shipped = 0 and s.name <> 'spec_relay' and t.name not in (KEEP) and t.temporal_type <> 1;
-- テンポラル表は履歴も一緒に消せないので、名前を出して止まる（空にしない表に入れるか、別に扱う）。
declare @temporal nvarchar(max);
select @temporal = string_agg(cast(quotename(e.schema_name) + '.' + quotename(e.table_name) as nvarchar(max)), cast(', ' as nvarchar(max)))
from #spec_relay_emptied e join sys.tables t on t.object_id = e.object_id where t.temporal_type = 2;
if @temporal is not null
begin
  declare @temporal_msg nvarchar(2048) = 'system-versioned temporal tables are not emptied by this script: ' + @temporal + ' (add them to $Keep or handle them separately)';
  throw 50000, @temporal_msg, 1;
end
-- 残す表が空にする表を外部キーで指していれば、残す表まで消さないよう、はっきり止まる。
declare @kept nvarchar(max);
select @kept = string_agg(cast(name as nvarchar(max)), cast(', ' as nvarchar(max))) from (
  select distinct quotename(ps.name) + '.' + quotename(pt.name) as name
  from sys.foreign_keys fk
  join #spec_relay_emptied e on e.object_id = fk.referenced_object_id
  join sys.tables pt on pt.object_id = fk.parent_object_id
  join sys.schemas ps on ps.schema_id = pt.schema_id
  where fk.parent_object_id not in (select object_id from #spec_relay_emptied)
) x;
if @kept is not null
begin
  declare @kept_msg nvarchar(2048) = 'kept tables refer to tables that would be emptied: ' + @kept + ' (take them out of $Keep or drop the reference)';
  throw 50000, @kept_msg, 1;
end
-- もともと有効だった制約（信頼済み／未信頼）と、止まっていたトリガーを覚えておく。
-- もともと無効だった制約は、nocheck constraint all のまま戻さない（検証も有効化もしない）。
select fk.object_id, fk.name into #spec_relay_trusted_fk
from sys.foreign_keys fk join #spec_relay_emptied e on e.object_id = fk.parent_object_id where fk.is_disabled = 0 and fk.is_not_trusted = 0;
select cc.object_id, cc.name into #spec_relay_trusted_check
from sys.check_constraints cc join #spec_relay_emptied e on e.object_id = cc.parent_object_id where cc.is_disabled = 0 and cc.is_not_trusted = 0;
select fk.object_id, fk.name into #spec_relay_untrusted_fk
from sys.foreign_keys fk join #spec_relay_emptied e on e.object_id = fk.parent_object_id where fk.is_disabled = 0 and fk.is_not_trusted = 1;
select cc.object_id, cc.name into #spec_relay_untrusted_check
from sys.check_constraints cc join #spec_relay_emptied e on e.object_id = cc.parent_object_id where cc.is_disabled = 0 and cc.is_not_trusted = 1;
select tr.parent_id as object_id, tr.name into #spec_relay_disabled_trigger
from sys.triggers tr join #spec_relay_emptied e on e.object_id = tr.parent_id where tr.is_disabled = 1 and tr.parent_class = 1;
-- Disable constraints and triggers on every table first, so deleting a parent table
-- never hits an active foreign key from a child table deleted later.
declare @sql nvarchar(max) = '';
select @sql = @sql + 'alter table ' + quotename(schema_name) + '.' + quotename(table_name) + ' nocheck constraint all; '
  + 'alter table ' + quotename(schema_name) + '.' + quotename(table_name) + ' disable trigger all; '
from #spec_relay_emptied;
exec sys.sp_executesql @sql;
set @sql = '';
select @sql = @sql + 'delete from ' + quotename(schema_name) + '.' + quotename(table_name) + '; '
from #spec_relay_emptied;
exec sys.sp_executesql @sql;
-- トリガーは初期データの投入では働かせる（もともと止まっていたものだけ止め直す）。
set @sql = '';
select @sql = @sql + 'alter table ' + quotename(schema_name) + '.' + quotename(table_name) + ' enable trigger all; '
from #spec_relay_emptied;
select @sql = @sql + 'disable trigger ' + quotename(e.schema_name) + '.' + quotename(tr.name) + ' on ' + quotename(e.schema_name) + '.' + quotename(e.table_name) + '; '
from #spec_relay_disabled_trigger tr join #spec_relay_emptied e on e.object_id = tr.object_id;
exec sys.sp_executesql @sql;
'@
$before = $before.Replace('DBNAME', $Db).Replace('KEEP', $KeepList)
# 初期データのあと：ID 列の採番を今の最大値に合わせる（空の表は最初の値に戻す。一度も行が入っていない表はそのまま）。
# 制約は確かめ直してから有効に戻す（初期データが外部キーを破っていれば、ここで止まって全部戻る）。
# メモリ最適化表の採番と、シーケンス（CREATE SEQUENCE）は戻さない（docs/DATABASE.md）。
$after = @'
select row_number() over (order by e.schema_name, e.table_name) as rn,
  e.schema_name, e.table_name, ic.name as column_name,
  cast(ic.seed_value as bigint) - cast(ic.increment_value as bigint) as seed_minus,
  ic.last_value
into #spec_relay_identity
from sys.identity_columns ic
join #spec_relay_emptied e on e.object_id = ic.object_id
join sys.tables t on t.object_id = ic.object_id
where t.is_memory_optimized = 0;
declare @i int = 1;
declare @n int = (select count(*) from #spec_relay_identity);
while @i <= @n
begin
  declare @schema sysname, @table sysname, @column sysname, @seed_minus bigint, @last_value sql_variant;
  select @schema = schema_name, @table = table_name, @column = column_name, @seed_minus = seed_minus, @last_value = last_value
  from #spec_relay_identity where rn = @i;
  declare @max nvarchar(50) = null;
  declare @stmt nvarchar(max) = 'select @m = cast(max(' + quotename(@column) + ') as nvarchar(50)) from '
    + quotename(@schema) + '.' + quotename(@table);
  exec sys.sp_executesql @stmt, N'@m nvarchar(50) output', @m = @max output;
  if @max is not null
  begin
    set @stmt = 'dbcc checkident (''' + replace(quotename(@schema) + '.' + quotename(@table), '''', '''''') + ''', reseed, ' + @max + ') with no_infomsgs';
    exec sys.sp_executesql @stmt;
  end
  -- sys.identity_columns.last_value stays NULL until a row has ever been inserted (and remains non-NULL after DELETE).
  -- Skipping RESEED on never-inserted tables avoids making their first generated value seed - 1.
  else if @last_value is not null
  begin
    set @stmt = 'dbcc checkident (''' + replace(quotename(@schema) + '.' + quotename(@table), '''', '''''') + ''', reseed, ' + cast(@seed_minus as nvarchar(50)) + ') with no_infomsgs';
    exec sys.sp_executesql @stmt;
  end
  set @i = @i + 1;
end
-- Restore constraints one by one so originally disabled constraints stay disabled and unvalidated.
declare @sql nvarchar(max) = '';
select @sql = @sql + 'alter table ' + quotename(e.schema_name) + '.' + quotename(e.table_name) + ' with check check constraint ' + quotename(x.name) + '; '
from #spec_relay_trusted_fk x join #spec_relay_emptied e on e.object_id = x.object_id;
select @sql = @sql + 'alter table ' + quotename(e.schema_name) + '.' + quotename(e.table_name) + ' with check check constraint ' + quotename(x.name) + '; '
from #spec_relay_trusted_check x join #spec_relay_emptied e on e.object_id = x.object_id;
select @sql = @sql + 'alter table ' + quotename(e.schema_name) + '.' + quotename(e.table_name) + ' nocheck constraint ' + quotename(x.name) + '; '
  + 'alter table ' + quotename(e.schema_name) + '.' + quotename(e.table_name) + ' check constraint ' + quotename(x.name) + '; '
from #spec_relay_untrusted_fk x join #spec_relay_emptied e on e.object_id = x.object_id;
select @sql = @sql + 'alter table ' + quotename(e.schema_name) + '.' + quotename(e.table_name) + ' nocheck constraint ' + quotename(x.name) + '; '
  + 'alter table ' + quotename(e.schema_name) + '.' + quotename(e.table_name) + ' check constraint ' + quotename(x.name) + '; '
from #spec_relay_untrusted_check x join #spec_relay_emptied e on e.object_id = x.object_id;
exec sys.sp_executesql @sql;
commit transaction;
'@
$beforeFile = Write-KitSqlFile $before
$afterFile = Write-KitSqlFile $after
try {
  # 確かめる・空にする・初期データ・採番・制約を1つの接続・1つのトランザクションにする（どこかで失敗すれば元のまま）。
  Invoke-KitSqlFiles $Db (@($beforeFile) + $seedFiles + @($afterFile))
} finally {
  Remove-Item -LiteralPath $beforeFile, $afterFile -Force -ErrorAction SilentlyContinue
}
