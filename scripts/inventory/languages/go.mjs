export default {
  extensions: ['.go'],
  conditions: ['if_statement', 'for_clause', 'for_statement'],
  condition(node) {
    if (node.type !== 'for_statement') return node.childForFieldName('condition');
    return node.namedChildren.find((child) => !['for_clause', 'range_clause', 'block', 'comment'].includes(child.type));
  },
  calls: ['call_expression'],
  scopes: ['function_declaration', 'method_declaration', 'func_literal'],
  cases: ['expression_case', 'default_case'],
  unsupported: ['type_switch_statement'],
};
