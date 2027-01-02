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

// Plugins listen on the document, so each test must unload its own.
const loaded: (() => void)[] = [];

interface Harness {
  open: (path: string, ageMs?: number) => void;
  plugin: any;
  /** Obsidian firing `file-open` again for the note already open. */
  reopen: () => void;
  rename: (newName: string) => void;
  setEphemeralState: ReturnType<typeof vi.fn>;
  setCursor: ReturnType<typeof vi.fn>;
  settings: PluginSettings;
  unload: () => void;
}

/** One leaf whose `.inline-title` element is reused from note to note. */
async function createPlugin(titleEl: HTMLElement): Promise<Harness> {
  const setCursor = vi.fn();
  const editor = { focus: vi.fn(), getLine: () => '', lineCount: () => 1, setCursor };
  const setEphemeralState = vi.fn();
  let onRename: ((file: unknown) => void) | undefined;
  const view = Object.assign(Object.create(MarkdownView.prototype), {
    containerEl: { querySelector: () => titleEl },
    editor,
    file: null,
    leaf: { setEphemeralState }
  });
  const settings = new PluginSettings();
  settings.onCreate = 'title-highlighted';
  settings.titleBodyKey = 'Enter';
  settings.titleSeparator = ' - ';
  const cleanups: (() => void)[] = [];
  const plugin = new (Plugin as unknown as new () => any)();
  Object.assign(plugin, {
    app: {
      vault: {
        adapter: { exists: () => Promise.resolve(false) },
        on: (name: string, callback: (file: unknown) => void) => {
          if (name === 'rename') {
            onRename = callback;
          }
        }
      },
      workspace: { activeEditor: view, getActiveViewOfType: () => view, on: vi.fn() }
    },
    manifest: { dir: '' },
    register: (cleanup: () => void) => cleanups.push(cleanup),
    registerEvent: vi.fn()
  });
  await plugin.onloadImpl();
  loaded.push(() => {
    for (const cleanup of cleanups) {
      cleanup();
    }
  });
  Object.defineProperty(plugin, 'cursorSettings', { value: settings });

  return {
    open: (path, ageMs = 0) => {
      view.file = { basename: path.replace(/\.md$/, ''), path, stat: { ctime: Date.now() - ageMs } };
      plugin.handleFileOpen(view.file);
    },
    plugin,
    reopen: () => {
      plugin.handleFileOpen(view.file);
    },
    rename: (newName) => {
      // Obsidian mutates the same TFile, then redraws the title.
      view.file.path = `${newName}.md`;
      view.file.basename = newName;
      titleEl.textContent = newName;
      titleEl.ownerDocument.getSelection()?.removeAllRanges();
      onRename?.(view.file);
    },
    setEphemeralState,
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
  for (const unload of loaded.splice(0)) {
    unload();
  }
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

describe('renaming a new note', () => {
  const selected = (): string => document.getSelection()?.toString() ?? '';

  it('highlights the new title again', async () => {
    const titleEl = makeTitle();
    const { open, rename } = await createPlugin(titleEl);
    open('Untitled.md');
    vi.advanceTimersByTime(3000);
    rename('261228_153437');
    vi.advanceTimersByTime(200);
    expect(selected()).toBe('261228_153437');
  });

  it.each(['keydown', 'beforeinput', 'pointerdown'])('leaves focus alone after a %s from the user', async (type) => {
    const titleEl = makeTitle();
    const { open, rename, setEphemeralState } = await createPlugin(titleEl);
    open('Untitled.md');
    document.body.dispatchEvent(new Event(type, { bubbles: true }));
    setEphemeralState.mockClear();
    rename('My own name');
    vi.advanceTimersByTime(3000);
    expect(setEphemeralState).not.toHaveBeenCalled();
  });

  it('ignores a rename of an older note', async () => {
    const titleEl = makeTitle();
    const { open, rename, setEphemeralState } = await createPlugin(titleEl);
    open('Old.md', 60_000);
    rename('Renamed');
    vi.advanceTimersByTime(3000);
    expect(setEphemeralState).not.toHaveBeenCalled();
  });

  it('does nothing after the plugin is disabled', async () => {
    const titleEl = makeTitle();
    const { open, rename, setEphemeralState, unload } = await createPlugin(titleEl);
    open('Untitled.md');
    unload();
    setEphemeralState.mockClear();
    rename('261228_153437');
    vi.advanceTimersByTime(3000);
    expect(setEphemeralState).not.toHaveBeenCalled();
  });
});

describe('user input on a new note that a template renames', () => {
  /** Creation as traced live: open, defer, rename, open again, defer again. */
  async function createRenamed(msBeforeEnter: number): Promise<Harness> {
    const titleEl = makeTitle();
    const harness = await createPlugin(titleEl);
    harness.plugin.templaterWillProcess = () => true;
    const steps: [number, () => void][] = [
      [0, () => harness.open('Untitled.md')],
      [500, () => {
        harness.rename('270101_211004');
        harness.reopen();
      }]
    ];
    let now = 0;
    for (const [at, step] of steps.filter(([at]) => at <= msBeforeEnter)) {
      vi.advanceTimersByTime(at - now);
      now = at;
      step();
    }
    vi.advanceTimersByTime(msBeforeEnter - now);
    pressEnter(titleEl);
    titleEl.blur();
    harness.setEphemeralState.mockClear();
    for (const [at, step] of steps.filter(([at]) => at > msBeforeEnter)) {
      vi.advanceTimersByTime(at - msBeforeEnter);
      step();
    }
    vi.advanceTimersByTime(5000);
    return harness;
  }

  it.each([100, 400, 600, 900, 1200, 1600])('is not overridden after Enter at %i ms', async (ms) => {
    const { setEphemeralState } = await createRenamed(ms);
    expect(setEphemeralState).not.toHaveBeenCalled();
  });

  it('ignores a lone modifier key', async () => {
    const titleEl = makeTitle();
    const { open, rename, setEphemeralState } = await createPlugin(titleEl);
    open('Untitled.md');
    document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Meta' }));
    setEphemeralState.mockClear();
    rename('261228_153437');
    vi.advanceTimersByTime(3000);
    expect(setEphemeralState).toHaveBeenCalled();
  });
});

describe('typing in a new note before its title is highlighted', () => {
  // Obsidian leaves the caret at the start of a title it has just redrawn.
  function caretAtStart(titleEl: HTMLElement): void {
    titleEl.focus();
    document.getSelection()?.collapse(titleEl.firstChild, 0);
  }

  /** Characters before the caret, whichever node the selection is anchored in. */
  function caret(titleEl: HTMLElement): number {
    const range = document.createRange();
    const selection = document.getSelection();
    range.setStart(titleEl, 0);
    range.setEnd(selection?.anchorNode ?? titleEl, selection?.anchorOffset ?? 0);
    return range.toString().length;
  }

  async function createRenamed(keyBeforeRename?: string): Promise<[HTMLElement, Harness]> {
    const titleEl = makeTitle();
    const harness = await createPlugin(titleEl);
    harness.plugin.templaterWillProcess = () => true;
    harness.open('Untitled.md');
    if (keyBeforeRename) {
      titleEl.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: keyBeforeRename }));
    }
    harness.rename('270101_211004');
    titleEl.textContent = '270101_211004';
    harness.reopen();
    caretAtStart(titleEl);
    return [titleEl, harness];
  }

  it('puts a Space after the new name, not before it', async () => {
    const [titleEl] = await createRenamed();
    titleEl.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: ' ' }));
    expect(caret(titleEl)).toBe('270101_211004'.length);
  });

  it('moves the caret to the end when typing began before the rename', async () => {
    const [titleEl] = await createRenamed(' ');
    vi.advanceTimersByTime(200);
    expect(caret(titleEl)).toBe('270101_211004'.length);
  });

  it('leaves the caret alone for a key that does not type', async () => {
    const [titleEl] = await createRenamed();
    titleEl.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' }));
    expect(caret(titleEl)).toBe(0);
  });
});

describe('a name typed before a template renames the note', () => {
  const NEW_NAME = '270101_211004';

  async function typeThenRename(typed: string): Promise<[HTMLElement, ReturnType<typeof vi.fn>]> {
    const titleEl = makeTitle();
    const { open, rename } = await createPlugin(titleEl);
    const insert = vi.fn((_command: string, _ui: boolean, value: string) => {
      titleEl.textContent = value;
      return true;
    });
    document.execCommand = insert;
    open('Untitled.md');
    titleEl.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: typed.slice(-1) }));
    titleEl.textContent = typed;
    titleEl.dispatchEvent(new InputEvent('input', { bubbles: true }));
    rename(NEW_NAME);
    vi.advanceTimersByTime(500);
    return [titleEl, insert];
  }

  it('keeps what was typed after the old name', async () => {
    const [titleEl] = await typeThenRename('Untitled ab');
    expect(titleEl.textContent).toBe(`${NEW_NAME} ab`);
  });

  it('keeps a name that replaced the old one', async () => {
    const [titleEl] = await typeThenRename('Meeting');
    expect(titleEl.textContent).toBe('Meeting');
  });

  it('leaves the user\'s own rename alone', async () => {
    const [, insert] = await typeThenRename(NEW_NAME);
    expect(insert).not.toHaveBeenCalled();
  });

  it('sends a key pressed before the title has focus into the title', async () => {
    const titleEl = makeTitle();
    const { open, plugin } = await createPlugin(titleEl);
    plugin.templaterWillProcess = () => true;
    open('Untitled.md');
    titleEl.blur();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'M' }));
    expect(document.activeElement).toBe(titleEl);
    expect(document.getSelection()?.toString()).toBe('Untitled');
  });
});

describe('the separator pressed before the title is ready', () => {
  it('is added after the name, not typed over it', async () => {
    const titleEl = makeTitle();
    const { open, plugin } = await createPlugin(titleEl);
    plugin.templaterWillProcess = () => true;
    const insert = vi.fn();
    document.execCommand = insert;
    open('Untitled.md');
    titleEl.blur();
    const key = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: ' ' });
    document.body.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(true);
    expect(insert).toHaveBeenCalledWith('insertText', false, ' - ');
    expect(document.getSelection()?.isCollapsed).toBe(true);
  });
});
