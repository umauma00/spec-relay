export default {
  extensions: ['.php'],
  conditions: ['if_statement', 'else_if_clause', 'conditional_expression', 'while_statement', 'do_statement', 'for_statement'],
  calls: ['function_call_expression', 'member_call_expression', 'nullsafe_member_call_expression', 'scoped_call_expression'],
  scopes: ['class_declaration', 'method_declaration', 'function_definition', 'anonymous_function', 'arrow_function'],
  cases: ['case_statement', 'default_statement'],
  unsupported: ['match_expression'],
};
