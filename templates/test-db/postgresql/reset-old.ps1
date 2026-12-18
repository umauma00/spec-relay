# テスト用のデータベースを初期データに戻す（bdd.mjs run old --reset がシナリオごとに呼ぶ）。
. "$PSScriptRoot/db-common.ps1"
if (-not (Test-Mark)) { throw "$Db にキットの印（spec_relay.spec_relay_owner）がないので、何もせずに止めます。先に create-old-db.ps1 を実行してください。" }
$keepList = ($Keep | ForEach-Object { "'$_'" }) -join ', '
# 印のスキーマ、空にしない表、拡張機能の表を除く、すべての表を空にする。
$empty = @'
do $$
declare t text;
begin
  select string_agg(format('%I.%I', n.nspname, c.relname), ', ') into t
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p') and not c.relispartition
      and n.nspname not in ('pg_catalog', 'information_schema', 'spec_relay') and n.nspname not like 'pg\_%'
      and c.relname not in (KEEP)
      and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e');
  if t is not null then execute 'truncate table ' || t || ' restart identity'; end if;
end
$$
'@
$empty = $empty.Replace('KEEP', $keepList)
# 初期データが id を直に入れても次の採番がぶつからないよう、連番を今の最大値に合わせる。
$sequences = @'
do $$
declare r record; s text; m bigint;
begin
  for r in select a.attrelid::regclass::text as tbl, a.attname as col
      from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p') and a.attnum > 0 and not a.attisdropped
        and n.nspname not in ('pg_catalog', 'information_schema', 'spec_relay') and n.nspname not like 'pg\_%'
  loop
    s := pg_get_serial_sequence(r.tbl, r.col);
    if s is not null then
      execute format('select max(%I) from %s', r.col, r.tbl) into m;
      if m is null then perform setval(s, 1, false); else perform setval(s, m, true); end if;
    end if;
  end loop;
end
$$
'@
# 確かめる・空にする・初期データ・連番を1つのトランザクションにする（どこかで失敗すれば元のまま）。
Invoke-Psql $Db (@('-1', '-c', $Guard, '-c', $empty) + (Get-Files $Seed) + @('-c', $sequences)) | Out-Null
