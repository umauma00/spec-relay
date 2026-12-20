import { classify } from './effects.mjs';
import { identities, tokens } from './identity.mjs';

const position = (node) => ({ line: node.startPosition.row + 1, column: node.startPosition.column + 1 });
const code = (node) => tokens(node, true).join(' ');
const parts = (node) => node.children.filter((n) => !n.type.includes('comment'));
const logical = new Map([['&&', 'all'], ['and', 'all'], ['||', 'any'], ['or', 'any']]);
const comparison = /^(?:[<>]=?|={2,3}|!={1,2}|<>|is|is not|in|not in|=~|!~)$/;

// Descend only through direct operands. A callback inside a predicate has
// its own scope and must not contribute comparisons to this branch.
function expression(node, comparisons = []) {
  const children = parts(node);
  const [left, op, right] = children;
  if (left?.type === '(' && right?.type === ')') return { ...expression(op, comparisons), grouped: true };
  if (children.length === 2 && ['!', 'not'].includes(left.text)) return { kind: 'not', child: expression(op, comparisons) };
  if (children.length === 3 && logical.has(op.text.toLowerCase())) {
    return { kind: logical.get(op.text.toLowerCase()), operator: op.text, children: [expression(left, comparisons), expression(right, comparisons)] };
  }
  if (node.type === 'comparison_operator' || (children.length === 3 && comparison.test(op.text))) {
    const chain = [];
    for (let i = 1; i + 1 < children.length; i += 2) {
      const item = { kind: 'compare', left: code(children[i - 1]), operator: children[i].text, right: code(children[i + 1]) };
      comparisons.push(item);
      chain.push(item);
    }
    if (chain.length) return chain.length === 1 ? chain[0] : { kind: 'all', chained: true, children: chain };
  }
  return { kind: 'predicate', text: code(node) };
}

// Keep simple call names, never receiver arguments or computed literals.
function calleeName(field) {
  const fn = field('function');
  const receiver = field('object') ?? field('receiver') ?? field('scope');
  const method = field('name') ?? field('method');
  if (!fn && !method) return '';
  const prefix = receiver ? tokens(receiver, true).join('') + (field('scope') ? '::' : '.') : '';
  return prefix + tokens(fn ?? method, true).join('').replace(/^await(?=\w)/, '');
}

export function walk(root, { language, spec, path, rules }) {
  const identify = identities(language, path);
  const candidates = [];
  const diagnostics = [];
  function visit(node, scope, parent, guards) {
    const { type } = node;
    const field = (name) => node.childForFieldName(name);
    const diagnose = (code, tag) => diagnostics.push({ code, syntax: type, ...position(node), tag });
    if (node.isError || node.isMissing) diagnose('syntax-error');
    if (spec.unsupported?.includes(type)) diagnose('unsupported-syntax', type.includes('switch') ? 'switch' : 'match');
    if (spec.aliases?.(node, field)) diagnose('alias-not-resolved');
    if (spec.scopes.includes(type)) {
      const name = field('name') ?? node.parent?.childForFieldName('name');
      scope = [...scope, name?.text ?? type];
      parent = null;
      guards = [];
    }
    const isCase = spec.cases?.includes(type);
    const exception = ['catch_clause', 'except_clause', 'rescue'].includes(type);
    let test;
    if (isCase || exception) {
      test = field('value') ?? field('type') ?? node.namedChildren.find((n) => !['block', 'body_statement', 'statement_list'].includes(n.type) && !n.type.endsWith('_statement'));
      if (type.includes('default') || node.firstChild?.text === 'default') test = node.firstChild;
      test ??= node.firstChild;
    } else if (spec.conditions.includes(type)) {
      test = spec.condition ? spec.condition(node) : field('condition');
      if (!test && type !== 'for_statement' && type !== 'for_clause') diagnose('unsupported-syntax', 'condition');
    }
    let branch = parent;
    if (test) {
      const comparisons = [];
      let tree = expression(test, comparisons);
      if (/^(unless|until)/.test(type)) tree = { kind: 'not', child: tree };
      const candidate = identify(scope, type, test, parent);
      Object.assign(candidate, position(node), { kind: 'condition', syntax: type, tree, comparisons });
      if (isCase || exception) candidate.tag = isCase ? 'switch' : 'exception';
      candidates.push(candidate);
      branch = { id: candidate.id, occurrence: candidate.occurrence };
    }
    if (spec.calls.includes(type)) {
      const callee = calleeName(field);
      const effect = classify(language, callee, field('arguments'), rules);
      if (effect) {
        const candidate = identify(scope, type, node, parent);
        candidates.push(Object.assign(candidate, position(node), { kind: 'effect', syntax: type, callee, guards, ...effect }));
      }
    }
    const operator = field('operator')?.text;
    const short = logical.get(operator?.toLowerCase());
    for (const child of node.namedChildren) {
      let nested = guards;
      if (short && child.id === field('right')?.id && field('left')) {
        nested = [...guards, { condition: expression(field('left')), truthy: short === 'all' }];
      }
      const insideTest = test && child.startIndex >= test.startIndex && child.endIndex <= test.endIndex;
      visit(child, scope, insideTest ? parent : branch, nested);
    }
  }
  visit(root, [], null, []);
  if (root.hasError && !diagnostics.some((d) => d.code === 'syntax-error')) diagnostics.push({ code: 'syntax-error', ...position(root) });
  return { candidates, diagnostics, partial: root.hasError };
}
