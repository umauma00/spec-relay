export default {
  extensions: ['.py'],
  conditions: ['if_statement', 'elif_clause', 'while_statement', 'conditional_expression'],
  condition: (node) => node.type === 'conditional_expression' ? node.namedChildren.filter((n) => !n.isExtra && !n.type.includes('comment'))[1] : node.childForFieldName('condition'),
  calls: ['call'],
  scopes: ['class_definition', 'function_definition', 'lambda'],
  unsupported: ['match_statement'],
};
