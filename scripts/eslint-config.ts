import type { Linter } from 'eslint';

import { defineEslintConfigs } from 'obsidian-dev-utils/script-utils/linters/eslint-config';

const allConfigs: Linter.Config[] = defineEslintConfigs();

export const configs: Linter.Config[] = allConfigs.filter((config) => !isMisScopedManifestConfig(config));

/**
 * This version of obsidian-dev-utils re-scopes every obsidianmd config except
 * the `package.json` one onto the TypeScript sources. obsidianmd 0.6.0 ships
 * `manifest.json` and `LICENSE` configs too, which would turn type information
 * off for the sources, so drop them until obsidian-dev-utils is upgraded.
 */
function isMisScopedManifestConfig(config: Linter.Config): boolean {
  const parserOptions = config.languageOptions?.['parserOptions'] as Record<string, unknown> | undefined;
  const isUntyped = parserOptions?.['projectService'] === false;
  const isNonJsLanguage = config.language === 'json/json' || config.language === 'obsidianmd/plain-text';
  return (isUntyped || isNonJsLanguage) && !JSON.stringify(config.files ?? []).includes('package.json');
}
