import { LocalSettingsRecoveryStore } from '@mnaoumov/obsidian-lib/settings-recovery';
import { Notice } from 'obsidian';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { Plugin } from './Plugin.ts';

import { PluginSettingsComponent } from './PluginSettingsComponent.ts';
import { PluginSettingsTab } from './PluginSettingsTab.ts';

// The library keeps a copy of data.json in IndexedDB before changing its shape.
const keepCopy = vi.spyOn(LocalSettingsRecoveryStore.prototype, 'keep').mockResolvedValue({ id: '1', keptAt: 0, path: '', rawText: '', reason: 'lossy-rewrite' } as Awaited<ReturnType<LocalSettingsRecoveryStore['keep']>>);

function copy(value: unknown): unknown {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/**
 * The real library settings component over an in-memory data.json. As in
 * Obsidian, `disk.data` is `null` when there is no file and `undefined` when the
 * file is there but cannot be parsed.
 */
async function loadSettings(initial: unknown, exists = initial !== null, rawText?: string) {
  const disk = { data: initial, exists, writes: 0 };
  const fake = {
    app: {
      vault: {
        adapter: {
          exists: (): Promise<boolean> => Promise.resolve(disk.exists),
          read: (): Promise<string> => rawText === undefined ? Promise.reject(new Error('unreadable')) : Promise.resolve(rawText),
          stat: (): Promise<null> => Promise.resolve(null)
        }
      }
    },
    loadData: (): Promise<unknown> => Promise.resolve(copy(disk.data)),
    manifest: { dir: '.obsidian/plugins/cursor-control', id: 'cursor-control' },
    on: (): unknown => ({ asyncEventSource: { offref: (): void => {} } }),
    saveData: (data: unknown): Promise<void> => {
      disk.data = copy(data);
      disk.exists = true;
      disk.writes++;
      return Promise.resolve();
    }
  } as unknown as Plugin;
  const component = new PluginSettingsComponent(fake);
  component.load();
  await component.whenLoadedFromFile();
  const tab = new PluginSettingsTab(fake, component);
  return { component, disk, tab };
}

function stored(disk: { data: unknown }): Record<string, unknown> | undefined {
  return disk.data as Record<string, unknown> | undefined;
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
  ])('persists %s', async (key, value, expected) => {
    const { disk, tab } = await loadSettings(initial);
    await tab.setControlValue(key, value);
    expect(stored(disk)?.[key]).toEqual(expected);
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
    expect(stored(disk)?.['onCreate']).toBe('end');
    expect(keepCopy).toHaveBeenCalledWith(expect.objectContaining({ rawText: expect.stringContaining('cursorPosition') as string }));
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

/** What Obsidian's `loadData` resolves with when data.json is bad or half-synced. */
describe.each([
  ['unparsable (undefined)', undefined],
  ['a literal null', null],
  ['a number', 5],
  ['a string', 'x'],
  ['an array', []]
])('a data.json that is %s', (_label, bad) => {
  beforeEach(() => {
    Notice.messages.length = 0;
  });

  it('at startup is not written over, and the user is told once', async () => {
    const { disk, tab } = await loadSettings(bad, true);
    expect(disk.writes).toBe(0);
    await tab.setControlValue('onCreate', 'end');
    expect(disk.writes).toBe(0);
    expect(disk.data).toEqual(bad);
    expect(Notice.messages).toHaveLength(1);
  });

  it('after an external change keeps the live settings', async () => {
    const { component, disk, tab } = await loadSettings({ onCreate: 'end' });
    disk.data = bad;
    await component.onExternalSettingsChange();
    expect(tab.getControlValue('onCreate')).toBe('end');
    await tab.setControlValue('onOpen', 'body');
    expect(disk.data).toEqual(bad);
  });

  it('is followed again once it loads', async () => {
    const { component, disk, tab } = await loadSettings({ onCreate: 'end' });
    disk.data = bad;
    await component.onExternalSettingsChange();
    disk.data = { onCreate: 'body' };
    await component.onExternalSettingsChange();
    expect(tab.getControlValue('onCreate')).toBe('body');
    await tab.setControlValue('onOpen', 'end');
    expect(stored(disk)).toMatchObject({ onCreate: 'body', onOpen: 'end' });
  });
});

describe('a data.json that the library also fails to parse', () => {
  it('is kept as a recovery copy, left alone, and reported once', async () => {
    Notice.messages.length = 0;
    keepCopy.mockClear();
    const { component, disk, tab } = await loadSettings(undefined, true, '{ "onCreate": "en');
    await component.onExternalSettingsChange();
    await tab.setControlValue('onCreate', 'body');
    expect(disk.writes).toBe(0);
    expect(keepCopy).toHaveBeenCalledWith(expect.objectContaining({ rawText: '{ "onCreate": "en' }));
    expect(Notice.messages).toHaveLength(1);
  });
});

describe('a data.json that is deleted while loaded', () => {
  it('is not recreated until the user changes a setting', async () => {
    const { component, disk, tab } = await loadSettings({ onCreate: 'end' });
    Object.assign(disk, { data: null, exists: false, writes: 0 });
    await component.onExternalSettingsChange();
    expect(disk.writes).toBe(0);
    await tab.setControlValue('onOpen', 'body');
    expect(stored(disk)).toMatchObject({ onOpen: 'body' });
  });
});

describe('folder rules', () => {
  const rules = (disk: { data: unknown }): unknown => stored(disk)?.['folderRules'];

  it('adds, edits and deletes a rule', async () => {
    const { disk, tab } = await loadSettings(null);
    await tab.addFolderRule();
    await tab.setControlValue('folderRules.0.folder', 'daily');
    await tab.setControlValue('folderRules.0.onCreate', 'end');
    expect(tab.getControlValue('folderRules.0.onCreate')).toBe('end');
    expect(rules(disk)).toEqual([{ folder: 'daily', onCreate: 'end', onOpen: 'inherit' }]);
    await tab.deleteFolderRule(0);
    expect(rules(disk)).toEqual([]);
  });

  it('ignores an edit to a rule that was just deleted', async () => {
    const { disk, tab } = await loadSettings({ folderRules: [{ folder: 'a' }] });
    await Promise.all([tab.deleteFolderRule(0), tab.setControlValue('folderRules.0.folder', 'b')]);
    expect(rules(disk)).toEqual([]);
  });

  it('completes a partial rule on load', async () => {
    const { tab } = await loadSettings({ folderRules: [{ folder: 'a' }] });
    expect(tab.getControlValue('folderRules.0.onOpen')).toBe('inherit');
  });

  it('shows one section per rule, and says when a rule cannot apply', async () => {
    const { tab } = await loadSettings({ excludedFolders: ['t'], folderRules: [{ folder: 'daily' }, { folder: 't/x' }, {}] });
    const groups = (tab.getSettingDefinitions() as { heading: string; id?: string; items: { desc?: string }[] }[])
      .filter((group) => group.id?.startsWith('folderRules.'));
    expect(groups.map((group) => group.heading)).toEqual(['daily', 't/x', 'New rule']);
    expect(groups.map((group) => group.items[0]?.desc)).toEqual([
      '',
      'This rule does nothing, because the folder is excluded below.',
      'This rule does nothing until you choose a folder.'
    ]);
  });

  it('redraws when a heading changes, not when a position does', async () => {
    const { tab } = await loadSettings({ folderRules: [{ folder: 'a' }] });
    const update = vi.spyOn(tab, 'update');
    await tab.setControlValue('folderRules.0.onCreate', 'end');
    expect(update).not.toHaveBeenCalled();
    await tab.setControlValue('folderRules.0.folder', 'b');
    expect(update).toHaveBeenCalledOnce();
  });
});
