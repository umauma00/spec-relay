# 印のある検証用 SQL Server の定義だけを読み取る。
param([string]$Database, [Parameter(Mandatory=$true)][string]$OutFile)
. "$PSScriptRoot/db-common.ps1"
if (-not $PSBoundParameters.ContainsKey('Database')) { $Database = $Db }
if ($Database -cnotmatch '^[a-z0-9][a-z0-9_]*_spec_relay\z' -or $Database.Length -gt 63) { throw "検証用の名前ではありません（$Database）" }
if (-not (Test-DatabaseExists $Database)) { throw "$Database がありません。" }
if (-not (Test-Mark $Database)) { throw "$Database にキットの印がありません。" }

$sql = @'
SET NOCOUNT ON;
IF DB_NAME() <> 'DBNAME' OR OBJECT_ID('spec_relay.spec_relay_owner', 'U') IS NULL
  THROW 50000, 'not a spec-relay test database', 1;
IF NOT (ISNULL(HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'VIEW DEFINITION'), 0) = 1
     OR ISNULL(HAS_PERMS_BY_NAME(NULL, NULL, 'VIEW ANY DEFINITION'), 0) = 1)
  THROW 50000, 'VIEW DEFINITION or VIEW ANY DEFINITION required', 1;

IF EXISTS (
  SELECT 1 FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id
  WHERE IN_SCOPE AND (
    EXISTS (SELECT 1 FROM sys.check_constraints c WHERE c.parent_object_id=t.object_id AND c.definition IS NULL)
    OR EXISTS (SELECT 1 FROM sys.default_constraints d WHERE d.parent_object_id=t.object_id AND d.definition IS NULL)
    OR EXISTS (SELECT 1 FROM sys.computed_columns p WHERE p.object_id=t.object_id AND p.definition IS NULL)
    OR EXISTS (SELECT 1 FROM sys.indexes i WHERE i.object_id=t.object_id AND i.has_filter=1 AND i.filter_definition IS NULL)
    OR EXISTS (SELECT 1 FROM sys.triggers tr LEFT JOIN sys.sql_modules m ON m.object_id=tr.object_id
               WHERE tr.parent_class=1 AND tr.parent_id=t.object_id AND m.definition IS NULL)
  )
) THROW 50000, 'unreadable schema definition', 1;

DECLARE @doc nvarchar(max) = (
  SELECT 1 AS schemaVersion, 'sqlserver' AS engine, DB_NAME() AS [database],
    CONVERT(varchar(33), SYSUTCDATETIME(), 126) + 'Z' AS capturedAt,
    JSON_QUERY(COALESCE((SELECT s.name AS [schema], t.name,
      JSON_QUERY(COALESCE((SELECT c.name, c.column_id AS ordinal, u.name AS [type.name],
        CASE WHEN u.is_user_defined=1 THEN QUOTENAME(SCHEMA_NAME(u.schema_id))+'.'+QUOTENAME(u.name) END AS [type.userType],
        COALESCE(st.name,u.name) AS [type.systemType], c.max_length AS [type.maxLength],
        c.precision AS [type.precision], c.scale AS [type.scale], c.collation_name AS [type.collation],
        c.is_nullable AS nullable,
        JSON_QUERY((SELECT CONVERT(varchar(50),ic.seed_value) AS seed, CONVERT(varchar(50),ic.increment_value) AS increment
          FROM sys.identity_columns ic WHERE ic.object_id=c.object_id AND ic.column_id=c.column_id
          FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)) AS [identity],
        JSON_QUERY((SELECT p.definition, p.is_persisted AS persisted FROM sys.computed_columns p
          WHERE p.object_id=c.object_id AND p.column_id=c.column_id FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)) AS computed,
        JSON_QUERY((SELECT d.definition FROM sys.default_constraints d
          WHERE d.object_id=c.default_object_id FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)) AS [default]
       FROM sys.columns c JOIN sys.types u ON u.user_type_id=c.user_type_id
       LEFT JOIN sys.types st ON st.user_type_id=c.system_type_id AND st.system_type_id=c.system_type_id
       WHERE c.object_id=t.object_id ORDER BY c.column_id FOR JSON PATH, INCLUDE_NULL_VALUES), '[]')) AS [columns],
      JSON_QUERY(COALESCE((SELECT CASE WHEN i.is_primary_key=1 THEN 'primary' WHEN i.is_unique_constraint=1 THEN 'unique' ELSE 'index' END AS kind,
         i.is_unique AS [unique], CAST(CASE WHEN i.type IN (1,5) THEN 1 ELSE 0 END AS bit) AS [clustered],
         i.is_disabled AS disabled, i.filter_definition AS [filter],
         JSON_QUERY(COALESCE((SELECT COL_NAME(k.object_id,k.column_id) AS name, k.is_descending_key AS [descending], k.is_included_column AS included
          FROM sys.index_columns k WHERE k.object_id=i.object_id AND k.index_id=i.index_id
          ORDER BY k.is_included_column,k.key_ordinal,k.index_column_id FOR JSON PATH), '[]')) AS [columns]
       FROM sys.indexes i WHERE i.object_id=t.object_id AND i.type<>0 AND i.is_hypothetical=0
       ORDER BY i.index_id FOR JSON PATH, INCLUDE_NULL_VALUES), '[]')) AS [keys],
      JSON_QUERY(COALESCE((SELECT JSON_QUERY('['+cols.localNames+']') AS [columns], OBJECT_SCHEMA_NAME(f.referenced_object_id) AS referencedSchema,
          OBJECT_NAME(f.referenced_object_id) AS referencedTable, JSON_QUERY('['+cols.remoteNames+']') AS referencedColumns,
          f.delete_referential_action_desc AS onDelete, f.update_referential_action_desc AS onUpdate,
          f.is_disabled AS disabled, f.is_not_trusted AS notTrusted
       FROM sys.foreign_keys f CROSS APPLY (
         SELECT STRING_AGG(CAST(NCHAR(34)+STRING_ESCAPE(COL_NAME(fc.parent_object_id,fc.parent_column_id),'json')+NCHAR(34) AS nvarchar(max)), ',')
                  WITHIN GROUP (ORDER BY fc.constraint_column_id) AS localNames,
                STRING_AGG(CAST(NCHAR(34)+STRING_ESCAPE(COL_NAME(fc.referenced_object_id,fc.referenced_column_id),'json')+NCHAR(34) AS nvarchar(max)), ',')
                  WITHIN GROUP (ORDER BY fc.constraint_column_id) AS remoteNames
         FROM sys.foreign_key_columns fc WHERE fc.constraint_object_id=f.object_id
       ) cols WHERE f.parent_object_id=t.object_id FOR JSON PATH), '[]')) AS foreignKeys,
      JSON_QUERY(COALESCE((SELECT ck.definition, ck.is_disabled AS disabled, ck.is_not_trusted AS notTrusted,
          COL_NAME(ck.parent_object_id,ck.parent_column_id) AS [column]
       FROM sys.check_constraints ck WHERE ck.parent_object_id=t.object_id FOR JSON PATH, INCLUDE_NULL_VALUES), '[]')) AS checks,
      JSON_QUERY(COALESCE((SELECT tr.name, JSON_QUERY((SELECT '['+STRING_AGG(NCHAR(34)+e.type_desc+NCHAR(34), ',')+']'
          FROM sys.trigger_events e WHERE e.object_id=tr.object_id)) AS events,
          tr.is_instead_of_trigger AS insteadOf, tr.is_disabled AS disabled, m.definition
       FROM sys.triggers tr LEFT JOIN sys.sql_modules m ON m.object_id=tr.object_id
       WHERE tr.parent_class=1 AND tr.parent_id=t.object_id FOR JSON PATH), '[]')) AS triggers
     FROM sys.tables t JOIN sys.schemas s ON t.schema_id=s.schema_id
     WHERE IN_SCOPE ORDER BY s.name,t.name FOR JSON PATH), '[]')) AS tables
  FOR JSON PATH, WITHOUT_ARRAY_WRAPPER
);
SELECT @doc AS schema_document;
'@
$scope = "t.is_ms_shipped=0 AND NOT (s.name='spec_relay' AND t.name='spec_relay_owner') AND t.name NOT IN ($KeepList)"
$sql = $sql.Replace('IN_SCOPE', $scope).Replace('DBNAME', $Database)
# -y 0 で長さを制限せず、折り返された行を空白を削らずにつなぐ。
$json = (Invoke-KitSql $Database @('-y', '0', '-w', '65535', '-Q', $sql)) -join ''
# 見出しを出す sqlcmd では列名と区切り線だけを取り除く。
$json = $json -replace '^\s*schema_document\s*-+\s*(?=\{)', ''
$doc = ConvertFrom-Json -InputObject $json -ErrorAction Stop
if ($doc.schemaVersion -ne 1 -or $doc.database -cne $Database -or $null -eq $doc.tables) { throw '定義の JSON を確認できません。' }
[IO.File]::WriteAllText($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutFile), $json, (New-Object Text.UTF8Encoding($false)))
