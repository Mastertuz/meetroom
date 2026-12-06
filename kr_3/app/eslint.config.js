'use strict';

const js = require('@eslint/js');

const common = {
  ...js.configs.recommended.rules,
  eqeqeq: ['error', 'always', { null: 'ignore' }],
  'no-var': 'error', 'prefer-const': 'error', 'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
  'no-shadow': 'error', 'no-eval': 'error', 'no-implied-eval': 'error', 'no-throw-literal': 'error', 'no-return-assign': 'off',
  complexity: ['error', 15], 'max-depth': ['error', 4], 'max-params': ['error', 6],
  'max-lines': ['error', { max: 520, skipBlankLines: true }], 'max-len': ['error', { code: 180, ignoreStrings: true, ignoreTemplateLiterals: true }],
  semi: ['error', 'always'], quotes: ['error', 'single', { avoidEscape: true, allowTemplateLiterals: true }], 'comma-dangle': ['error', 'only-multiline'],
};
const globals = (names) => Object.fromEntries(names.map((n) => [n, 'readonly']));
const NODE = globals(['AbortSignal', 'require', 'module', 'process', '__dirname', 'console', 'Buffer', 'setTimeout', 'setInterval', 'clearInterval', 'clearTimeout', 'URL',
  'URLSearchParams', 'fetch', 'performance', 'Response', 'AbortController', 'DOMException']);
const BROWSER = globals(['window', 'document', 'location', 'history', 'navigator', 'fetch', 'URL', 'URLSearchParams', 'AbortController', 'crypto', 'Blob',
  'Node', 'HTMLButtonElement', 'Event', 'MutationObserver', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']);

module.exports = [
  { ignores: ['**/node_modules/**', 'public/docs/**', 'tests/load/k6.js'] },
  { files: ['src/**/*.js', 'scripts/**/*.js', 'tests/**/*.js', 'eslint.config.js'], languageOptions: { sourceType: 'commonjs', globals: NODE }, rules: common },
  { files: ['scripts/**/*.js'], rules: { complexity: 'off', 'max-depth': 'off' } }, // разовые утилиты: генераторы данных с вложенными циклами
  { files: ['public/js/**/*.js'], languageOptions: { sourceType: 'module', globals: BROWSER }, rules: common },
];
