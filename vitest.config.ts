import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      // Point `obsidian` and `obsidian-dev-utils` imports to our stubs so
      // Tests run in Node without the Obsidian desktop runtime.
      'obsidian': resolve(import.meta.dirname, 'src/__mocks__/obsidian.ts'),
      'obsidian-dev-utils/obsidian/plugin/plugin': resolve(import.meta.dirname, 'src/__mocks__/obsidian-dev-utils.ts'),
      'obsidian-dev-utils/obsidian/plugin/plugin-settings-tab': resolve(import.meta.dirname, 'src/__mocks__/obsidian-dev-utils.ts')
    }
  },
  test: {
    coverage: {
      exclude: ['src/**/*.test.ts', 'src/**/*.d.*.ts', 'src/__mocks__/**'],
      include: ['src/**/*.ts'],
      provider: 'v8'
    },
    environment: 'jsdom',
    globals: true,
    include: ['src/**/*.test.ts'],
    server: {
      // Inlined so that its `obsidian` imports resolve to the stub too.
      deps: { inline: ['obsidian-dev-utils'] }
    }
  }
});
