// @ts-check
// ESLint 10 flat config for apps/web (owned by Dev B; the root config ignores this folder).
//
// Same TypeScript rules as the root config, plus the Next.js and React Hooks plugins used
// directly. `eslint-config-next` is not used: it bundles eslint-plugin-react, whose peer range
// stops at ESLint 9.7, while the repo is on ESLint 10 (see the Next.js 16.5 ESLint docs,
// "Using the plugin directly").
import js from '@eslint/js';
import nextPlugin from '@next/eslint-plugin-next';
import eslintConfigPrettier from 'eslint-config-prettier/flat';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { databaseGuardRules } from '../../eslint/database-guard.js';

export default defineConfig([
  globalIgnores(['.next/', 'node_modules/', 'next-env.d.ts', 'public/mockServiceWorker.js']),

  {
    files: ['**/*.{js,mjs,cjs,ts,tsx}'],
    extends: [js.configs.recommended, tseslint.configs.strictTypeChecked],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.browser },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      '@next/next': nextPlugin,
      'react-hooks': reactHooks,
    },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs['core-web-vitals'].rules,
      ...reactHooks.configs.recommended.rules,

      // Same as the root config (CLAUDE.md rule 22).
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      eqeqeq: ['error', 'always'],
      'no-console': 'error',
    },
  },

  // Import guard (CLAUDE.md rule 3): the browser app never touches Prisma, pg or raw SQL.
  {
    files: ['**/*.{js,mjs,cjs,ts,tsx}'],
    rules: databaseGuardRules,
  },

  // The mock API (development only) logs what the real API would email, like its local log-only
  // email sender, and reports broken mocks; nothing else may write to the console.
  {
    files: ['src/mocks/**/*.ts'],
    rules: { 'no-console': ['error', { allow: ['info', 'warn', 'error'] }] },
  },

  // Plain JS config files are not part of the tsconfig, so lint them without type information.
  {
    files: ['**/*.{js,mjs,cjs}'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: { ...globals.node } },
  },

  // Must stay last: turns off rules that conflict with Prettier.
  eslintConfigPrettier,
]);
