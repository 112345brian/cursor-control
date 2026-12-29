import type { ReadonlyDeep } from 'type-fest';

import { normalizePath } from 'obsidian';

import type {
  CursorPosition,
  CursorPositionOrNone,
  PluginSettings
} from './PluginSettings.ts';

export interface FolderRule {
  readonly folder: string;
  readonly onCreate: 'inherit' | CursorPosition;
  readonly onOpen: 'inherit' | CursorPositionOrNone;
}

const CREATE_VALUES = new Set(['body', 'end', 'inherit', 'title', 'title-highlighted']);
const OPEN_VALUES = new Set([...CREATE_VALUES, 'none']);

export const EMPTY_RULE: FolderRule = { folder: '', onCreate: 'inherit', onOpen: 'inherit' };

/** Where the cursor goes in a note that says nothing itself: the deepest matching rule, else the general setting. */
export function defaultPosition(settings: ReadonlyDeep<PluginSettings>, path: string, isNew: boolean): CursorPositionOrNone {
  const key = isNew ? 'onCreate' : 'onOpen';
  const matches = settings.folderRules
    .filter((rule) => isInFolder(path, rule.folder))
    .sort((a, b) => normalizeFolder(b.folder).length - normalizeFolder(a.folder).length);
  for (const rule of matches) {
    const value = rule[key];
    if (value !== 'inherit') {
      return value;
    }
  }
  return settings[key];
}

/** A blank folder, or the vault root, matches nothing. */
export function isInFolder(path: string, folder: string): boolean {
  const normalized = normalizeFolder(folder);
  if (!normalized || normalized === '/') {
    return false;
  }
  return path === normalized || path.startsWith(`${normalized}/`);
}

/** Data.json can be hand-edited or half-synced, so every rule is completed. */
export function sanitizeFolderRules(value: unknown): FolderRule[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item: unknown): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .map((item) => ({
      folder: typeof item['folder'] === 'string' ? item['folder'] : '',
      onCreate: CREATE_VALUES.has(item['onCreate'] as string) ? item['onCreate'] as FolderRule['onCreate'] : 'inherit',
      onOpen: OPEN_VALUES.has(item['onOpen'] as string) ? item['onOpen'] as FolderRule['onOpen'] : 'inherit'
    }));
}

function normalizeFolder(folder: string): string {
  const trimmed = folder.trim();
  return trimmed ? normalizePath(trimmed) : '';
}
