const web = { fetch: 'http.request', 'fs.writeFile': 'file.write', 'fs.writeFileSync': 'file.write' };
const apis = {
  javascript: web, typescript: web,
  php: { file_put_contents: 'file.write', curl_exec: 'http.request', mail: 'mail.send', mb_send_mail: 'mail.send', exec: 'process.exec' },
  java: { 'Files.writeString': 'file.write', 'Files.write': 'file.write' },
  csharp: { SaveChangesAsync: 'db.write', SaveChanges: 'db.write', 'File.WriteAllText': 'file.write' },
  python: { 'requests.post': 'http.request', 'requests.get': 'http.request', 'subprocess.run': 'process.exec' },
  go: { 'http.Post': 'http.request', 'http.Get': 'http.request', 'os.WriteFile': 'file.write' },
  ruby: { 'File.write': 'file.write', 'Net::HTTP.post': 'http.request', send_mail: 'mail.send' },
};

// PHP function and method names are case-insensitive, and a project rule may
// write a method call with '.', '->' or '?->'; compare those forms as one.
const phpKey = (name) => name.toLowerCase().replaceAll('?->', '.').replaceAll('->', '.');

function httpContext(args) {
  const [url, , context] = args?.namedChildren.filter((n) => !n.isExtra && !n.type.includes('comment')) ?? [];
  if (/^['"]https?:\/\//i.test(url?.text)) return true;
  const call = context?.firstNamedChild;
  return call?.type === 'function_call_expression' && call.childForFieldName('function')?.text.toLowerCase() === 'stream_context_create' &&
    call.descendantsOfType('array_element_initializer').some((entry) => /^['"]http['"]\s*=>/i.test(entry.text));
}

// Old PHP and C# mostly write with SQL text, not with a repository. A literal
// that starts with a writing verb says what it does; a statement built
// elsewhere ($sql) may write, so the known database calls are listed with low
// confidence rather than left out. A literal that only reads is no effect.
const sqlCalls = {
  php: /^(?:mysql_(?:unbuffered_|db_)?query|mysqli_(?:real_|multi_)?query|pg_query|sqlsrv_query|odbc_exec|(?:mysqli_|mysqli_stmt_|sqlsrv_|oci_|odbc_|pg_)execute|.*\.(?:exec|execute|multi_query))$/,
  csharp: /\.ExecuteNonQuery(?:Async)?$/,
  java: /\.(?:executeUpdate|executeLargeUpdate)$/,
};
const sqlMethod = /\.(?:query|exec|execute|prepare|multi_query|executeUpdate|prepareStatement|ExecuteSqlCommand(?:Async)?|ExecuteSqlRaw(?:Async)?)$/i;
const sqlWrite = /^[a-z@$]{0,2}["']{1,3}\s*(?:insert|update|delete|replace|merge|truncate|create|alter|drop|exec|call)\b/i;
const sqlRead = /^[a-z@$]{0,2}["']{1,3}\s*(?:select|show|describe|explain|set|use)\b/i;

function sqlEffect(language, name, args) {
  const known = sqlCalls[language]?.test(name);
  if (!known && !sqlMethod.test(name)) return null;
  const texts = args?.namedChildren.filter((n) => !n.isExtra && !n.type.includes('comment')).map((n) => n.text) ?? [];
  if (texts.some((t) => sqlWrite.test(t))) return { category: 'db.write', basis: 'sql-literal', confidence: 'high' };
  if (!known || texts.some((t) => sqlRead.test(t))) return null;
  // ExecuteNonQuery and executeUpdate exist to write; a PHP query call may only read.
  return language === 'php' ? { category: 'db.write', basis: 'sql-unresolved', confidence: 'low' }
    : { category: 'db.write', basis: 'method-name', confidence: 'medium' };
}

// file_get_contents with a context argument we cannot resolve inline (a
// variable, a helper call): the HTTP use may be real, so say so instead of
// silently counting nothing.
export function httpContextUnresolved(language, callee, args) {
  if (language !== 'php' || phpKey(callee) !== 'file_get_contents') return false;
  const list = args?.namedChildren.filter((n) => !n.isExtra && !n.type.includes('comment')) ?? [];
  return list.length >= 3 && !httpContext(args);
}

export function classify(language, callee, args, rules) {
  const rule = rules.find((r) => r.language === language &&
    (language === 'php' ? phpKey(r.callee) === phpKey(callee) : r.callee === callee));
  if (rule) return { category: rule.category, basis: 'project-rule', confidence: 'high', ruleId: rule.id };
  const name = callee.replaceAll('?.', '.').replaceAll('?->', '.').replaceAll('->', '.');
  const api = language === 'csharp' && /\.SaveChanges(Async)?$/.test(name) ? name.split('.').at(-1)
    : language === 'php' ? name.toLowerCase() : name;
  if (Object.hasOwn(apis[language], api)) return { category: apis[language][api], basis: 'api-name', confidence: 'high' };
  if (language === 'php' && api === 'file_get_contents' && httpContext(args)) {
    return { category: 'http.request', basis: 'http-context', confidence: 'medium' };
  }
  const sql = sqlEffect(language, api, args);
  if (sql) return sql;
  if (language === 'csharp' && /\.(?:PostAsync|PutAsync|DeleteAsync|SendAsync|GetResponse(?:Async)?)$/.test(name)) {
    return { category: 'http.request', basis: 'method-name', confidence: 'medium' };
  }
  if (/(?:repository|repo)\.save$/i.test(name)) return { category: 'db.write', basis: 'method-name', confidence: 'medium' };
  if (/^(cache|memory|map|list)\.save$/i.test(name)) return { category: 'external.call', basis: 'ambiguous-name', confidence: 'low' };
  if (/(save|send)$/i.test(name)) return { category: 'external.call', basis: 'method-name', confidence: 'low' };
  return null;
}
