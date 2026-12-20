const web = { fetch: 'http.request', 'fs.writeFile': 'file.write', 'fs.writeFileSync': 'file.write' };
const apis = {
  javascript: web, typescript: web,
  php: { file_put_contents: 'file.write', mail: 'mail.send', mb_send_mail: 'mail.send', exec: 'process.exec' },
  java: { 'Files.writeString': 'file.write', 'Files.write': 'file.write' },
  csharp: { SaveChangesAsync: 'db.write', SaveChanges: 'db.write', 'File.WriteAllText': 'file.write' },
  python: { 'requests.post': 'http.request', 'requests.get': 'http.request', 'subprocess.run': 'process.exec' },
  go: { 'http.Post': 'http.request', 'http.Get': 'http.request', 'os.WriteFile': 'file.write' },
  ruby: { 'File.write': 'file.write', 'Net::HTTP.post': 'http.request', send_mail: 'mail.send' },
};

function httpContext(args) {
  const [url, , context] = args?.namedChildren.filter((n) => !n.type.includes('comment')) ?? [];
  if (/^['"]https?:\/\//i.test(url?.text)) return true;
  const call = context?.firstNamedChild;
  return call?.type === 'function_call_expression' && call.childForFieldName('function')?.text === 'stream_context_create' &&
    call.descendantsOfType('array_element_initializer').some((entry) => /^['"]http['"]\s*=>/i.test(entry.text));
}

export function classify(language, callee, args, rules) {
  const rule = rules.find((r) => r.language === language && r.callee === callee);
  if (rule) return { category: rule.category, basis: 'project-rule', confidence: 'high', ruleId: rule.id };
  const name = callee.replaceAll('?.', '.');
  const api = language === 'csharp' && /\.SaveChanges(Async)?$/.test(name) ? name.split('.').at(-1) : name;
  if (Object.hasOwn(apis[language], api)) return { category: apis[language][api], basis: 'api-name', confidence: 'high' };
  if (language === 'php' && name === 'file_get_contents' && httpContext(args)) {
    return { category: 'http.request', basis: 'http-context', confidence: 'medium' };
  }
  if (/(?:repository|repo)\.save$/i.test(name)) return { category: 'db.write', basis: 'method-name', confidence: 'medium' };
  if (/^(cache|memory|map|list)\.save$/i.test(name)) return { category: 'external.call', basis: 'ambiguous-name', confidence: 'low' };
  if (/(save|send)$/i.test(name)) return { category: 'external.call', basis: 'method-name', confidence: 'low' };
  return null;
}
