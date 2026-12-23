import type { Linter } from 'eslint';

import { defineEslintConfigs } from '@mnaoumov/obsidian-dev-toolkit/linters/eslint-config';

export const configs: Linter.Config[] = [
  ...defineEslintConfigs(),
  {
    // Naming, layout and wording preferences of the library author's own code
    // base; adopting them would rename files or locals, or change UI text or
    // how settings behave.
    rules: {
      // Flags `this` of a `PluginBase` subclass, whose type is built by a mixin.
      '@typescript-eslint/no-unsafe-class-instance-assignment': 'off',
      'obsidian-dev-toolkit/no-user-facing-frontmatter': 'off',
      // Would replace the folder list with the library's glob and regex matcher.
      'obsidian-dev-toolkit/prefer-path-settings': 'off',
      'typescript-dev-toolkit/require-multiline-jsdoc': 'off',
      'unicorn/consistent-boolean-name': 'off',
      'unicorn/filename-case': 'off',
      'unicorn/name-replacements': 'off',
      'unicorn/prefer-continue': 'off',
      'unicorn/prefer-early-return': 'off',
      'unicorn/prefer-ternary': 'off',
      'unicorn/single-line-block-comment-style': 'off'
    }
  }
];
