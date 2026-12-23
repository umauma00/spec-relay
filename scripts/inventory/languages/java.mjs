export default {
  extensions: ['.java'],
  conditions: ['if_statement', 'ternary_expression', 'while_statement', 'do_statement', 'for_statement'],
  calls: ['method_invocation'],
  scopes: ['class_declaration', 'method_declaration', 'constructor_declaration', 'lambda_expression'],
  cases: ['switch_label'],
};
