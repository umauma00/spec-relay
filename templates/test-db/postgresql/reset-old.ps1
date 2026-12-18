# テスト用のデータベースを初期データに戻す（bdd.mjs run old --reset がシナリオごとに呼ぶ）。
. "$PSScriptRoot/db-common.ps1"
if (-not (Test-Mark)) { throw "$Db にキットの印（spec_relay.spec_relay_owner）がないので、何もせずに止めます。先に create-old-db.ps1 を実行してください。" }
$empty = @'
do $$
declare t text;
begin
  select string_agg(format('%I.%I', schemaname, tablename), ', ') into t
    from pg_tables where schemaname not in ('pg_catalog', 'information_schema', 'spec_relay');
  if t is not null then execute 'truncate table ' || t || ' restart identity cascade'; end if;
end
$$
'@
# 空にすることと初期データを入れることを1つのトランザクションにする（失敗すれば元のまま）。
Invoke-Psql $Db (@('-1', '-c', $empty) + (Get-Files $Seed)) | Out-Null
