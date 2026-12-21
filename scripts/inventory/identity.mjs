import { sha } from '../bdd-model.mjs';

// Keep literals atomic. Only the digest ever leaves the walker.
// Iterative: a deeply nested expression must not overflow the stack.
export function tokens(node, redact = false) {
  const out = [];
  const stack = [node];
  while (stack.length) {
    const n = stack.pop();
    if (!n || n.isExtra || n.type.includes('comment') || n.type === 'line_continuation') continue;
    if (/string|heredoc|nowdoc|character_literal|regex|char_literal|text_block/.test(n.type)) { out.push(redact ? "'…'" : n.text); continue; }
    if (redact && ['arguments', 'argument_list'].includes(n.type)) { out.push('(...)'); continue; }
    if (!n.childCount) { out.push(n.text); continue; }
    for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
  }
  return out;
}

export function identities(language, path) {
  const seen = new Map();
  // node may be one node or an array of nodes (case values plus the switch
  // selector), so changing any of them changes the id.
  return (scope, syntax, node, parent) => {
    const parts = Array.isArray(node) ? node.filter((n) => n !== null && n !== undefined).map((n) => typeof n === 'string' ? n : tokens(n)) : tokens(node);
    const id = sha(JSON.stringify([language, path, scope, syntax, parts]), 64);
    const matches = seen.get(id) ?? [];
    const identity = { id, scope: scope.map(name => /^[\p{L}\p{N}_$]+$/u.test(name) ? name : '?').join('.'), occurrence: matches.length + 1, parent, ambiguous: false };
    matches.push(identity);
    seen.set(id, matches);
    if (matches.length > 1) identity.ambiguous = matches[0].ambiguous = true;
    return identity;
  };
}
