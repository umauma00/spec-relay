import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { walk } from './tree.mjs';

// Loaded grammars, kept for the process: Language.load grows the WASM heap
// and never gives it back, so reloading per scan leaks memory in a process
// that scans more than once.
const languages = new Map();

// The dependency is code the scan executes. It must be the real files under
// migration/.local/analysis, not a link or junction pointing somewhere the
// git tracking check cannot see.
function rejectLinks(paths) {
  for (const file of paths) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) throw new Error(`Refusing to load analysis tools through a link: ${file}`);
  }
}

export async function withParsers(local, run) {
  const name = '@vscode/tree-sitter-wasm';
  const pkg = path.join(local, 'node_modules', name);
  const wasm = path.join(pkg, 'wasm');
  rejectLinks([
    path.dirname(path.dirname(local)), path.dirname(local), local,
    path.join(local, 'node_modules'), pkg, wasm,
    path.join(wasm, 'tree-sitter.js'), path.join(wasm, 'tree-sitter.wasm'),
  ]);
  const require = createRequire(path.resolve(local, 'package.json'));
  const entry = path.join(wasm, 'tree-sitter.js');
  const resolved = require.resolve(name);
  const same = process.platform === 'win32'
    ? resolved.toLowerCase() === entry.toLowerCase() : resolved === entry;
  if (!same) throw new Error('Unexpected tree-sitter entry point');
  const { Parser, Language } = require(name);
  await Parser.init({ locateFile: () => path.join(wasm, 'tree-sitter.wasm') });
  const parsers = new Map();
  try {
    return await run(async (grammar, text, options) => {
      if (!parsers.has(grammar)) {
        const key = `${wasm}\n${grammar}`;
        if (!languages.has(key)) {
          const file = path.join(wasm, `tree-sitter-${grammar}.wasm`);
          rejectLinks([file]);
          languages.set(key, await Language.load(fs.readFileSync(file)));
        }
        const parser = new Parser();
        parsers.set(grammar, parser);
        parser.setLanguage(languages.get(key));
      }
      const tree = parsers.get(grammar).parse(text);
      try { return walk(tree.rootNode, options); }
      finally { tree.delete(); }
    });
  } finally {
    for (const parser of parsers.values()) parser.delete();
  }
}
