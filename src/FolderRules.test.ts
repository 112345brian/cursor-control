import {
  describe,
  expect,
  it
} from 'vitest';

import type { FolderRule } from './FolderRules.ts';

import {
  defaultPosition,
  isInFolder,
  sanitizeFolderRules
} from './FolderRules.ts';
import { PluginSettings } from './PluginSettings.ts';

function settingsWith(...folderRules: FolderRule[]): PluginSettings {
  return Object.assign(new PluginSettings(), { folderRules, onCreate: 'title', onOpen: 'none' });
}

describe('isInFolder', () => {
  it.each([
    ['daily/a.md', 'daily', true],
    ['daily/sub/a.md', 'daily/', true],
    ['daily-old/a.md', 'daily', false],
    ['a.md', '', false],
    ['a.md', '  ', false],
    ['a.md', '/', false]
  ])('%s in "%s": %s', (path, folder, expected) => {
    expect(isInFolder(path, folder)).toBe(expected);
  });
});

describe('defaultPosition', () => {
  const rules = settingsWith(
    { folder: 'work', onCreate: 'body', onOpen: 'end' },
    { folder: 'work/daily', onCreate: 'end', onOpen: 'inherit' }
  );

  it('uses the general setting outside every rule', () => {
    expect(defaultPosition(rules, 'a.md', true)).toBe('title');
    expect(defaultPosition(rules, 'a.md', false)).toBe('none');
  });

  it('uses the rule for the folder', () => {
    expect(defaultPosition(rules, 'work/a.md', true)).toBe('body');
    expect(defaultPosition(rules, 'work/a.md', false)).toBe('end');
  });

  it('prefers the deepest folder, whatever the order', () => {
    expect(defaultPosition(rules, 'work/daily/a.md', true)).toBe('end');
    const reversed = settingsWith(...[...rules.folderRules].reverse());
    expect(defaultPosition(reversed, 'work/daily/a.md', true)).toBe('end');
  });

  it('falls through an inherited value to the next rule out', () => {
    expect(defaultPosition(rules, 'work/daily/a.md', false)).toBe('end');
  });
});

describe('sanitizeFolderRules', () => {
  it.each([undefined, null, 'x', 5, {}])('reads %s as no rules', (value) => {
    expect(sanitizeFolderRules(value)).toEqual([]);
  });

  it('completes partial rules and drops what is not a rule', () => {
    expect(sanitizeFolderRules([null, 'x', { folder: 'a' }, { folder: 5, onCreate: 'sideways', onOpen: 'none' }])).toEqual([
      { folder: 'a', onCreate: 'inherit', onOpen: 'inherit' },
      { folder: '', onCreate: 'inherit', onOpen: 'none' }
    ]);
  });

  it('does not take none for new notes', () => {
    expect(sanitizeFolderRules([{ folder: 'a', onCreate: 'none' }])[0]?.onCreate).toBe('inherit');
  });
});
