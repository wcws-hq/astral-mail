import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import nodePlugin from 'eslint-plugin-n';
import security from 'eslint-plugin-security';
import promise from 'eslint-plugin-promise';

export default tseslint.config(
  // mobile-app/ is its own project with its own dependencies, lint and typecheck (see docs/mobile-app.md).
  { ignores: ['dist/**', 'coverage/**', 'node_modules/**', 'mobile-app/**'] },
  {
    files: ['server/**/*.ts', 'test/**/*.ts', 'dev/**/*.ts'],
    extends: [
      js.configs.recommended,
      ...tseslint.configs.strictTypeChecked,
      security.configs.recommended,
      promise.configs['flat/recommended'],
    ],
    languageOptions: {
      globals: globals.node,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { n: nodePlugin },
    rules: {
      'no-console': 'error',
      'no-eval': 'error',
      'no-new-func': 'error',
      'n/no-process-env': 'error',
      // Flags every computed property access; with strict TypeScript it only produces false positives here.
      'security/detect-object-injection': 'off',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/ban-ts-comment': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  {
    files: ['server/config.ts', 'dev/**/*.ts', 'test/**/*.ts'],
    rules: { 'n/no-process-env': 'off' },
  },
  {
    files: ['dev/**/*.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    // node:test registers suites and cases at module load; its describe()/it() promises are not meant to be awaited.
    files: ['test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-floating-promises': 'off',
      '@typescript-eslint/no-unnecessary-condition': 'off',
      'security/detect-non-literal-fs-filename': 'off',
    },
  },
  {
    files: ['web/js/**/*.js'],
    extends: [js.configs.recommended, security.configs.recommended],
    languageOptions: { sourceType: 'module', globals: globals.browser },
    rules: {
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-implied-eval': 'error',
      'security/detect-object-injection': 'off',
    },
  },
  {
    files: ['web/sw.js'],
    extends: [js.configs.recommended, security.configs.recommended],
    languageOptions: { sourceType: 'module', globals: globals.serviceworker },
    rules: { 'no-eval': 'error', 'no-new-func': 'error', 'no-implied-eval': 'error', 'security/detect-object-injection': 'off' },
  },
  {
    // The browser end-to-end suite: Node code, with functions that puppeteer runs inside the page.
    files: ['e2e/**/*.js'],
    extends: [js.configs.recommended, security.configs.recommended, promise.configs['flat/recommended']],
    languageOptions: { sourceType: 'module', globals: { ...globals.node, ...globals.browser } },
    rules: {
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-implied-eval': 'error',
      'security/detect-object-injection': 'off',
      'security/detect-non-literal-fs-filename': 'off',
      // Patterns are built from fixed strings of the suite itself.
      'security/detect-non-literal-regexp': 'off',
    },
  },
  {
    files: ['eslint.config.js'],
    languageOptions: { globals: globals.node },
  },
);
