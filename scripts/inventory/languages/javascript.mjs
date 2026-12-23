export default {
  extensions: ['.js', '.mjs', '.cjs', '.jsx'],
  conditions: ['if_statement', 'ternary_expression', 'while_statement', 'do_statement', 'for_statement'],
  calls: ['call_expression'],
  scopes: ['class_declaration', 'function_declaration', 'method_definition', 'arrow_function', 'function_expression', 'generator_function_declaration'],
  cases: ['switch_case', 'switch_default'],
  aliases: (node, field) => (node.type === 'import_specifier' && field('alias')) ||
    (node.type === 'variable_declarator' && ['identifier', 'member_expression'].includes(field('value')?.type)),
};
