import javascript from './javascript.mjs';

export default {
  ...javascript,
  extensions: ['.ts', '.tsx'],
  grammar: (ext) => ext === '.tsx' ? 'tsx' : 'typescript',
};
