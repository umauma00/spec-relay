import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { walk } from './tree.mjs';

export async function withParsers(local, run) {
  const require = createRequire(path.resolve(local, 'package.json'));
  const name = '@vscode/tree-sitter-wasm';
  const wasm = path.resolve(local, 'node_modules', name, 'wasm');
  if (fs.realpathSync(require.resolve(name)) !== fs.realpathSync(path.join(wasm, 'tree-sitter.js'))) {
    throw new Error('Unexpected tree-sitter entry point');
  }
  const { Parser, Language } = require(name);
  await Parser.init({ locateFile: () => path.join(wasm, 'tree-sitter.wasm') });
  const parsers = new Map();
  try {
    return await run(async (grammar, text, options) => {
      if (!parsers.has(grammar)) {
        const bytes = fs.readFileSync(path.join(wasm, `tree-sitter-${grammar}.wasm`));
        const lang = await Language.load(bytes);
        const parser = new Parser();
        parsers.set(grammar, parser);
        parser.setLanguage(lang);
      }
      const tree = parsers.get(grammar).parse(text);
      try { return walk(tree.rootNode, options); }
      finally { tree.delete(); }
    });
  } finally {
    for (const parser of parsers.values()) parser.delete();
  }
}
