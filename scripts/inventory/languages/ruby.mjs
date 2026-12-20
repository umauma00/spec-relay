export default {
  extensions: ['.rb'],
  conditions: ['if', 'if_modifier', 'unless', 'unless_modifier', 'elsif', 'conditional', 'while', 'until', 'while_modifier', 'until_modifier'],
  calls: ['call'],
  scopes: ['class', 'module', 'method', 'singleton_method', 'lambda', 'do_block', 'block'],
  cases: ['when'],
  unsupported: ['case_match'],
};
