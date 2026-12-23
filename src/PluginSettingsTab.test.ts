import {
  describe,
  expect,
  it
} from 'vitest';

import type { Plugin } from './Plugin.ts';

import { PluginSettingsManager } from './PluginSettingsManager.ts';
import { PluginSettingsTab } from './PluginSettingsTab.ts';

function copy(value: unknown): unknown {
  return JSON.parse(String(JSON.stringify(value)));
}

/** The real dev-utils settings manager over an in-memory data.json. */
async function loadSettings(initial: unknown = null) {
  const disk = { data: initial as Record<string, unknown> | null };
  const fake = {
    app: {},
    loadData: (): Promise<unknown> => Promise.resolve(copy(disk.data)),
    manifest: { id: 'cursor-control' },
    saveData: (data: unknown): Promise<void> => {
      disk.data = copy(data) as Record<string, unknown>;
      return Promise.resolve();
    },
    get settings() {
      return manager.settingsWrapper.safeSettings;
    }
  } as Record<string, unknown>;
  const manager = new PluginSettingsManager(fake as unknown as Plugin);
  fake['settingsManager'] = manager;
  await manager.loadFromFile(true);
  const tab = new PluginSettingsTab(fake as unknown as Plugin);
  return { disk, tab };
}

describe.each([
  ['without data.json', null],
  ['with data.json', { onCreate: 'body' }]
])('settings %s', (_label, initial) => {
  it.each([
    ['onCreate', 'end', 'end'],
    ['onOpen', 'body', 'body'],
    ['titleSeparator', ' - ', ' - '],
    ['titleBodyKey', 'Enter', 'Enter'],
    ['excludedFolders', 'Templates\nDaily\n', ['Templates', 'Daily']]
  ])('persists %s', async (key, value, stored) => {
    const { disk, tab } = await loadSettings(initial);
    await tab.setControlValue(key, value);
    expect(disk.data?.[key]).toEqual(stored);
  });
});

describe('excluded folders control', () => {
  it('shows one folder per line', async () => {
    const { tab } = await loadSettings({ excludedFolders: ['a', 'b'] });
    expect(tab.getControlValue('excludedFolders')).toBe('a\nb');
  });
});
