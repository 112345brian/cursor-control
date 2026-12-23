import {
  describe,
  expect,
  it
} from 'vitest';

import type { Plugin } from './Plugin.ts';

import { PluginSettingsComponent } from './PluginSettingsComponent.ts';
import { PluginSettingsTab } from './PluginSettingsTab.ts';

function copy(value: unknown): unknown {
  return JSON.parse(String(JSON.stringify(value)));
}

/** The real dev-utils settings component over an in-memory data.json. */
async function loadSettings(initial: unknown = null) {
  const disk = { data: initial as Record<string, unknown> | null };
  const fake = {
    app: {},
    loadData: (): Promise<unknown> => Promise.resolve(copy(disk.data)),
    manifest: { id: 'cursor-control' },
    on: (): unknown => ({ asyncEventSource: { offref: (): void => {} } }),
    saveData: (data: unknown): Promise<void> => {
      disk.data = copy(data) as Record<string, unknown>;
      return Promise.resolve();
    }
  } as unknown as Plugin;
  const component = new PluginSettingsComponent(fake);
  component.load();
  await component.whenLoadedFromFile();
  const tab = new PluginSettingsTab(fake, component);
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

describe('stored settings', () => {
  it('migrates the v0.1 cursorPosition key to onCreate', async () => {
    const { disk, tab } = await loadSettings({ cursorPosition: 'end' });
    expect(tab.getControlValue('onCreate')).toBe('end');
    expect(disk.data?.['onCreate']).toBe('end');
  });

  it('writes nothing on a load with no data.json', async () => {
    const { disk } = await loadSettings(null);
    expect(disk.data).toBeNull();
  });

  it('keeps both of two overlapping edits', async () => {
    const { disk, tab } = await loadSettings(null);
    await Promise.all([tab.setControlValue('onCreate', 'end'), tab.setControlValue('onOpen', 'body')]);
    expect(disk.data).toMatchObject({ onCreate: 'end', onOpen: 'body' });
  });
});
