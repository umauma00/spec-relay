import { classify, httpContextUnresolved } from './effects.mjs';
import { identities, tokens } from './identity.mjs';

const position = (node) => ({ line: node.startPosition.row + 1, column: node.startPosition.column + 1 });
const code = (node) => tokens(node, true).join(' ');
// Extras (comments, Python line continuations) are not operands. Letting one
// into the child list shifts every position after it.
const parts = (node) => node.children.filter((n) => !n.isExtra && !n.type.includes('comment') && n.type !== 'line_continuation');
const logical = new Map([['&&', 'all'], ['and', 'all'], ['||', 'any'], ['or', 'any']]);
const comparison = /^(?:[<>]=?|={2,3}|!={1,2}|<>|is|is not|in|not in|=~|!~)$/;

// Descend only through direct operands. A callback inside a predicate has
// its own scope and must not contribute comparisons to this branch.
// Past the depth limit the shape is kept as a redacted predicate instead of
// overflowing the stack on a deeply nested expression.
function expression(node, comparisons = [], depth = 0) {
  if (depth > 100) return { kind: 'predicate', text: code(node) };
  const children = parts(node);
  const [left, op, right] = children;
  if (left?.type === '(' && right?.type === ')') return { ...expression(op, comparisons, depth + 1), grouped: true };
  if (children.length === 2 && ['!', 'not'].includes(left.text)) return { kind: 'not', child: expression(op, comparisons, depth + 1) };
  if (children.length === 3 && logical.has(op.text.toLowerCase())) {
    return { kind: logical.get(op.text.toLowerCase()), operator: op.text, children: [expression(left, comparisons, depth + 1), expression(right, comparisons, depth + 1)] };
  }
  if (node.type === 'comparison_operator' || (children.length === 3 && comparison.test(op.text))) {
    // Only a known comparison operator may be copied out. Anything else in
    // the operator position (error recovery, an unexpected extra) would
    // otherwise leak raw source, arguments included, into the output.
    const chain = [];
    for (let i = 1; i + 1 < children.length; i += 2) {
      if (children[i].isNamed || !comparison.test(children[i].text)) return { kind: 'predicate', text: code(node) };
      const item = { kind: 'compare', left: code(children[i - 1]), operator: children[i].text, right: code(children[i + 1]) };
      comparisons.push(item);
      chain.push(item);
    }
    if (chain.length) return chain.length === 1 ? chain[0] : { kind: 'all', chained: true, children: chain };
  }
  return { kind: 'predicate', text: code(node) };
}

// Keep simple call names, never receiver arguments or computed literals.
// PHP keeps its own call notation (->, ?->, ::) so a project rule can be
// written the way the source reads.
function calleeName(node, field, language) {
  const fn = field('function');
  const receiver = field('object') ?? field('receiver') ?? field('scope');
  const method = field('name') ?? field('method');
  if (!fn && !method) return '';
  // `await db?.SaveChangesAsync()`: the await keyword is not part of the name
  // (the C# grammar nests it inside the conditional access). Strip the node,
  // never edit the name text: awaitfetch is a name of its own.
  const nameTokens = (n) => {
    const list = tokens(n, true);
    return n.descendantsOfType('await_expression').length ? list.filter((token) => token !== 'await') : list;
  };
  const separator = field('scope') ? '::'
    : language === 'php' && receiver ? (node.type === 'nullsafe_member_call_expression' ? '?->' : '->')
    : '.';
  const prefix = receiver ? nameTokens(receiver).join('') + separator : '';
  return prefix + nameTokens(fn ?? method).join('');
}

// The expression a switch/case dispatches on, from the enclosing statement.
function selectorOf(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (['switch_statement', 'switch_expression', 'expression_switch_statement', 'type_switch_statement', 'case'].includes(parent.type)) {
      return parent.childForFieldName('value') ?? parent.childForFieldName('condition') ??
        parent.childForFieldName('subject') ?? parent.namedChildren.find((n) => !n.isExtra && !/body|block|statement_list/.test(n.type));
    }
    if (/function|method|class|lambda/.test(parent.type)) return null;
  }
  return null;
}

export function walk(root, { language, spec, path, rules }) {
  const identify = identities(language, path);
  const candidates = [];
  const diagnostics = [];
  // Iterative walk: legacy code can nest deeper than the call stack.
  const stack = [{ node: root, scope: [], parent: null, guards: [] }];
  while (stack.length) {
    const { node, scope: inherited, parent, guards } = stack.pop();
    let scope = inherited;
    let branchParent = parent;
    let branchGuards = guards;
    const { type } = node;
    const field = (name) => node.childForFieldName(name);
    const diagnose = (diagCode, tag) => diagnostics.push({ code: diagCode, syntax: type, ...position(node), tag });
    if (node.isError || node.isMissing) diagnose('syntax-error');
    if (spec.unsupported?.includes(type)) diagnose('unsupported-syntax', type.includes('switch') ? 'switch' : 'match');
    if (spec.aliases?.(node, field)) diagnose('alias-not-resolved');
    if (spec.scopes.includes(type)) {
      const name = field('name') ?? node.parent?.childForFieldName('name');
      scope = [...scope, name?.text ?? type];
      branchParent = null;
      branchGuards = [];
    }
    const isCase = spec.cases?.includes(type);
    const exception = ['catch_clause', 'except_clause', 'rescue'].includes(type);
    let tests = [];
    if (isCase || exception) {
      // Every value of the label (Java `case 1, 2:`, Ruby `when 1, 2`), not
      // just the first, and never the body.
      tests = node.namedChildren.filter((n) => !n.isExtra && !n.type.includes('comment') &&
        !['block', 'body_statement', 'statement_list'].includes(n.type) && !n.type.endsWith('_statement'));
      const single = field('value') ?? field('type');
      if (single && !tests.includes(single)) tests = [single];
      if (type.includes('default') || node.firstChild?.text === 'default') tests = [node.firstChild];
      if (!tests.length) tests = [node.firstChild].filter(Boolean);
    } else if (spec.conditions.includes(type)) {
      const test = spec.condition ? spec.condition(node) : field('condition');
      if (test) tests = [test];
      else if (type !== 'for_statement' && type !== 'for_clause') diagnose('unsupported-syntax', 'condition');
    }
    let branch = branchParent;
    if (tests.length) {
      const comparisons = [];
      const trees = tests.map((test) => expression(test, comparisons));
      let tree = trees.length === 1 ? trees[0] : { kind: 'any', children: trees };
      if (/^(unless|until)/.test(type)) tree = { kind: 'not', child: tree };
      const selector = isCase ? selectorOf(node) : null;
      const candidate = identify(scope, type, selector ? [selector, ...tests] : tests, branchParent);
      Object.assign(candidate, position(node), { kind: 'condition', syntax: type, tree, comparisons });
      if (selector) candidate.selector = code(selector);
      if (isCase || exception) candidate.tag = isCase ? 'switch' : 'exception';
      candidates.push(candidate);
      branch = { id: candidate.id, occurrence: candidate.occurrence };
    }
    if (spec.calls.includes(type)) {
      const callee = calleeName(node, field, language);
      const effect = classify(language, callee, field('arguments'), rules);
      if (effect) {
        // The guard and parent branch are part of what a decision covers:
        // flipping `active && fetch(...)` to `!active && fetch(...)` must
        // stale the old judgement, not inherit it.
        const candidate = identify(scope, type, [node, branchParent?.id ?? '', JSON.stringify(branchGuards)], branchParent);
        candidates.push(Object.assign(candidate, position(node), { kind: 'effect', syntax: type, callee, guards: branchGuards, ...effect }));
      } else if (httpContextUnresolved(language, callee, field('arguments'))) {
        diagnose('http-context-unresolved');
      }
    }
    const operator = field('operator')?.text;
    const short = logical.get(operator?.toLowerCase());
    const children = node.namedChildren;
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      let nested = branchGuards;
      if (short && child.id === field('right')?.id && field('left')) {
        nested = [...branchGuards, { condition: expression(field('left')), truthy: short === 'all' }];
      }
      const insideTest = tests.some((test) => child.startIndex >= test.startIndex && child.endIndex <= test.endIndex);
      stack.push({ node: child, scope, parent: insideTest ? branchParent : branch, guards: nested });
    }
  }
  if (root.hasError && !diagnostics.some((d) => d.code === 'syntax-error')) diagnostics.push({ code: 'syntax-error', ...position(root) });
  return { candidates, diagnostics, partial: root.hasError };
}
