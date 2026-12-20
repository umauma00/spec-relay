export default {
  extensions: ['.cs'],
  grammar: () => 'c-sharp',
  conditions: ['if_statement', 'conditional_expression', 'while_statement', 'do_statement', 'for_statement'],
  calls: ['invocation_expression'],
  scopes: ['class_declaration', 'method_declaration', 'constructor_declaration', 'local_function_statement', 'lambda_expression', 'anonymous_method_expression'],
  unsupported: ['switch_statement', 'switch_expression'],
};
