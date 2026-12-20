import { sha } from '../bdd-model.mjs';

// Keep literals atomic. Only the digest ever leaves the walker.
export function tokens(node, redact = false) {
  if (node.type.includes('comment')) return [];
  if (/string|heredoc|nowdoc|character_literal|regex|char_literal/.test(node.type)) return [redact ? "'…'" : node.text];
  if (redact && ['arguments', 'argument_list'].includes(node.type)) return ['(…)'];
  return node.childCount ? node.children.flatMap((child) => tokens(child, redact)) : [node.text];
}

export function identities(language, path) {
  const seen = new Map();
  return (scope, syntax, node, parent) => {
    const id = sha(JSON.stringify([language, path, scope, syntax, tokens(node)]), 64);
    const matches = seen.get(id) ?? [];
    const identity = { id, scope: scope.map(name => /^[\p{L}\p{N}_$]+$/u.test(name) ? name : '?').join('.'), occurrence: matches.length + 1, parent, ambiguous: false };
    matches.push(identity);
    seen.set(id, matches);
    if (matches.length > 1) identity.ambiguous = matches[0].ambiguous = true;
    return identity;
  };
}
