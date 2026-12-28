// @ts-check
import js from '@eslint/js';
import leyyo from '@leyyo/cli-eslint';
import prettier from 'eslint-config-prettier';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  { ignores: ['dist/', 'coverage/', 'src/assets/', 'node_modules/'] },
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  // This file is JavaScript: no type information.
  { files: ['**/*.js'], extends: [tseslint.configs.disableTypeChecked] },
  // The rules of Leyyo (size limits, file names, FQNs); they warn, but namespace-private is an error.
  leyyo.configs.recommended,
  // A literal instead of an enum, and import type for what is used as a type: types cost no code.
  { rules: { 'leyyo/no-enum': 'error' } },
  {
    files: ['**/*.ts'],
    rules: { '@typescript-eslint/consistent-type-imports': 'error' },
  },
  // Every decorator of a class or a member on its own line above it; --fix moves the member down.
  { rules: { 'leyyo/decorator-own-line': 'error' } },
  prettier,
);
