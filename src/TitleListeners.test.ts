import { MarkdownView } from 'obsidian';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import { Plugin } from './Plugin.ts';
import { PluginSettings } from './PluginSettings.ts';

const BODY = { ch: 0, line: 0 };

interface Harness {
  open: (path: string, ageMs?: number) => void;
  plugin: any;
  setCursor: ReturnType<typeof vi.fn>;
  settings: PluginSettings;
  unload: () => void;
}

/** One leaf whose `.inline-title` element is reused from note to note. */
async function createPlugin(titleEl: HTMLElement): Promise<Harness> {
  const setCursor = vi.fn();
  const editor = { focus: vi.fn(), getLine: () => '', lineCount: () => 1, setCursor };
  const view = Object.assign(Object.create(MarkdownView.prototype), {
    containerEl: { querySelector: () => titleEl },
    editor,
    file: null,
    leaf: { setEphemeralState: vi.fn() }
  });
  const settings = new PluginSettings();
  settings.onCreate = 'title-highlighted';
  settings.titleBodyKey = 'Enter';
  settings.titleSeparator = ' - ';
  const cleanups: (() => void)[] = [];
  const plugin = new (Plugin as unknown as new () => any)();
  Object.assign(plugin, {
    app: { vault: { adapter: { exists: () => Promise.resolve(false) } }, workspace: { activeEditor: view, getActiveViewOfType: () => view, on: vi.fn() } },
    manifest: { dir: '' },
    register: (cleanup: () => void) => cleanups.push(cleanup),
    registerEvent: vi.fn()
  });
  await plugin.onloadImpl();
  Object.defineProperty(plugin, 'cursorSettings', { value: settings });

  return {
    open: (path, ageMs = 0) => {
      view.file = { path, stat: { ctime: Date.now() - ageMs } };
      plugin.handleFileOpen(view.file);
    },
    plugin,
    setCursor,
    settings,
    unload: () => {
      for (const cleanup of cleanups) {
        cleanup();
      }
    }
  };
}

function pressEnter(el: HTMLElement): void {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
}

function makeTitle(doc: Document = document): HTMLElement {
  const el = doc.createElement('div');
  el.contentEditable = 'true';
  el.tabIndex = 0;
  el.textContent = 'Untitled';
  doc.body.append(el);
  return el;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('title listeners', () => {
  it('are removed when another note is opened', async () => {
    const titleEl = makeTitle();
    const { open, setCursor } = await createPlugin(titleEl);
    open('a.md');
    open('b.md', 60_000);
    pressEnter(titleEl);
    expect(setCursor).not.toHaveBeenCalled();
  });

  it('are removed on unload, and pending retries stop', async () => {
    const titleEl = makeTitle();
    const { open, setCursor, unload } = await createPlugin(titleEl);
    open('a.md');
    unload();
    titleEl.blur();
    vi.runAllTimers();
    pressEnter(titleEl);
    expect(setCursor).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(titleEl);
  });

  it('do not abort the retries of a new note at a previously used path', async () => {
    const titleEl = makeTitle();
    const { open, plugin } = await createPlugin(titleEl);
    const apply = vi.spyOn(plugin, 'setCursorPosition');
    // Type in A's title after its retry window is over, then move on.
    open('Untitled.md');
    vi.runAllTimers();
    titleEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
    open('b.md', 60_000);
    titleEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'y' }));

    open('Untitled.md');
    apply.mockClear();
    titleEl.blur();
    vi.runAllTimers();
    expect(apply).toHaveBeenCalled();
  });
});

describe('pop-out windows', () => {
  it('focuses, selects and intercepts keys in the title element\'s own document', async () => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const popout = frame.contentDocument as Document;
    const titleEl = makeTitle(popout);
    const { open, setCursor } = await createPlugin(titleEl);
    open('a.md');
    expect(popout.activeElement).toBe(titleEl);
    expect(popout.getSelection()?.toString()).toBe('Untitled');

    const insert = vi.fn();
    popout.execCommand = insert;
    titleEl.dispatchEvent(new InputEvent('beforeinput', { data: ' ', inputType: 'insertText' }));
    expect(insert).toHaveBeenCalledWith('insertText', false, ' - ');
    expect(setCursor).not.toHaveBeenCalledWith(BODY);
  });
});

describe('excluded folders', () => {
  it.each(['Templates/', '/Templates', 'Templates//', 'Templates\\'])('matches %j', async (folder) => {
    const { plugin, settings } = await createPlugin(makeTitle());
    settings.excludedFolders = [folder];
    expect(plugin.isExcluded({ path: 'Templates/a.md' })).toBe(true);
  });

  it.each(['', '/', '  '])('ignores the blank entry %j', async (folder) => {
    const { plugin, settings } = await createPlugin(makeTitle());
    settings.excludedFolders = [folder];
    expect(plugin.isExcluded({ path: 'Templates/a.md' })).toBe(false);
  });
});

describe('template-filled new note', () => {
  const lines = ['---', 'type: x', '---', '', 'Text', 'Last'];

  it.each(
    [
      ['body', { ch: 0, line: 4 }],
      ['end', { ch: 4, line: 5 }]
    ] as const
  )('places %s past the template', async (position, expected) => {
    const { plugin } = await createPlugin(makeTitle());
    const editor = { focus: vi.fn(), getLine: (n: number) => lines[n] ?? '', lineCount: () => lines.length, setCursor: vi.fn() };
    plugin.setCursorPosition({ editor }, position);
    expect(editor.setCursor).toHaveBeenCalledWith(expected);
  });
});

describe('an unreadable data.json', () => {
  it('fails the load instead of hanging, and writes nothing', async () => {
    const saveData = vi.fn();
    const plugin = new (Plugin as unknown as new () => any)();
    Object.assign(plugin, {
      app: { workspace: { on: vi.fn() } },
      loadData: () => Promise.reject(new SyntaxError('Unexpected token')),
      register: vi.fn(),
      registerEvent: vi.fn(),
      saveData
    });
    await expect(plugin.onloadImpl()).rejects.toThrow();
    expect(saveData).not.toHaveBeenCalled();
    expect(plugin.registerEvent).not.toHaveBeenCalled();
  });
});
