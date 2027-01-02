import type {
  MarkdownFileInfo,
  TAbstractFile,
  TFile
} from 'obsidian';
import type { ReadonlyDeep } from 'type-fest';

import { PluginSettingsTabComponent } from '@mnaoumov/obsidian-lib/components/plugin-settings-tab-component';
import { PluginBase } from '@mnaoumov/obsidian-lib/plugin/plugin';
import {
  MarkdownView,
  Platform
} from 'obsidian';

import type {
  CursorPosition,
  CursorPositionOrNone,
  PluginSettings
} from './PluginSettings.ts';

import {
  defaultPosition,
  isInFolder
} from './FolderRules.ts';
import { PluginSettingsComponent } from './PluginSettingsComponent.ts';
import { PluginSettingsTab } from './PluginSettingsTab.ts';

const NEW_FILE_TTL_MS = 5000;
const TEMPLATER_DEFER_MS = 350;
// Inspired by obsidian-last-position: apply, verify, retry if wrong.
// Mobile Obsidian initializes more slowly so we give it a longer window.
const MAX_RETRIES_DESKTOP = 10; //  10 × 100 ms = 1 s
const MAX_RETRIES_MOBILE = 20; //  20 × 100 ms = 2 s
const RETRY_DELAY_MS = 100;
// How often, and how long, to look for the redrawn title after a rename.
const TITLE_POLL_MS = 10;
const TITLE_POLLS = 100;
// Frontmatter requires at least an opening --- and one closing line.
const FRONTMATTER_MIN_LINES = 2;
// Since 2.2x `Templater` keeps its on-creation switch per device, not in data.json.
const TEMPLATER_LOCAL_SETTINGS_KEY = 'templater-local-settings';
// Any of these means the user has taken over, so focus is theirs from then on.
const USER_INPUT_EVENTS = ['beforeinput', 'keydown', 'pointerdown'] as const;

// Pressed on their own, these are usually the start of an app switch.
const MODIFIER_KEYS: ReadonlySet<string> = new Set(['Alt', 'Control', 'Meta', 'Shift']);

const VALID_FRONTMATTER_VALUES: ReadonlySet<CursorPositionOrNone> = new Set([
  'body',
  'end',
  'none',
  'title',
  'title-highlighted'
]);

interface EditorPosition {
  readonly ch: number;
  readonly line: number;
}

interface ObsidianPluginsRecord {
  readonly plugins?: Record<string, TemplaterPlugin>;
}

// Internal Obsidian plugin shape we need to inspect for `Templater` detection.
interface TemplaterPlugin {
  readonly settings?: TemplaterPluginSettings;
  readonly templater?: TemplaterPluginCore;
}

interface TemplaterPluginCore {
  readonly files_with_pending_templates?: Set<string>;
}

interface TemplaterPluginSettings {
  readonly trigger_on_file_creation?: boolean;
}

/** `Document.execCommand` without its deprecation marker. */
interface TextCommandDocument {
  // eslint-disable-next-line obsidian-dev-toolkit/no-local-obsidian-internals -- Local on purpose: no type shared with obsidian-typings carries it without the deprecation marker.
  readonly execCommand: (commandId: string, showUI: boolean, value: string) => boolean;
}

interface TypedTitle {
  readonly file: TFile;
  readonly oldName: string;
  readonly text: string;
}

export class Plugin extends PluginBase {
  public get cursorSettings(): ReadonlyDeep<PluginSettings> {
    return this.settingsComponent.settings;
  }

  private highlightedFile: null | TFile = null;
  private inputCleanup: (() => void) | null = null;
  private isStopped = false;
  // Only the newest retry chain runs: bumping this ends the ones before it.
  private retryGeneration = 0;
  // eslint-disable-next-line no-restricted-syntax -- Set in onloadImpl, before anything can read it.
  private settingsComponent!: PluginSettingsComponent;

  // Removes the separator/body-key listeners from the title element, which
  // Obsidian reuses from note to note.
  private titleCleanup: (() => void) | null = null;
  // What the user made of a new note's title, in case a rename overwrites it.
  private typed: null | TypedTitle = null;
  // New notes the user has typed or clicked in. A rename opens them again.
  private readonly userOwned = new WeakSet<TFile>();

  public clearTitleListeners(): void {
    this.titleCleanup?.();
    this.titleCleanup = null;
    this.stopWatchingNewFile();
  }

  public getBodyStart(editorInfo: MarkdownFileInfo): EditorPosition {
    const ed = editorInfo.editor;
    if (!ed) {
      return { ch: 0, line: 0 };
    }
    if (ed.lineCount() > 1 && ed.getLine(0).trim() === '---') {
      for (let i = 1; i < ed.lineCount(); i++) {
        if (ed.getLine(i).trim() === '---') {
          let bodyLine = i + 1;
          if (bodyLine < ed.lineCount() && ed.getLine(bodyLine).trim() === '') {
            bodyLine += 1;
          }
          return { ch: 0, line: Math.max(0, Math.min(bodyLine, ed.lineCount() - 1)) };
        }
      }
    }
    return { ch: 0, line: 0 };
  }

  public getFrontmatterOverride(view: MarkdownView, isNew: boolean): CursorPositionOrNone | null {
    const specificKey = isNew ? 'cursor-position-create' : 'cursor-position-open';
    return this.readFrontmatterKey(view, specificKey)
      ?? this.readFrontmatterKey(view, 'cursor-position');
  }

  public handleFileOpen(file: null | TFile): void {
    this.clearTitleListeners();
    if (!file) {
      return;
    }

    if (this.isExcluded(file)) {
      this.log('excluded:', file.path);
      return;
    }

    const isNew = this.isNewlyCreated(file);
    if (isNew) {
      if (this.userOwned.has(file)) {
        return;
      }
      // Before any deferral: a key pressed while waiting counts too.
      this.watchForUserInput(file);
    }

    const activeEditor = this.app.workspace.activeEditor;
    this.log('file-open', { activeEditor: activeEditor?.file?.path ?? null, ctime: file.stat.ctime, isNew, now: Date.now(), path: file.path });

    // `Templater` writes template content after its own 300 ms delay.
    // Defer past that so we read the final frontmatter and only apply
    // If the template explicitly declares a cursor-position key.
    if (isNew && this.templaterWillProcess(file)) {
      this.log('deferring for Templater');
      window.setTimeout(() => {
        const editor = this.app.workspace.activeEditor;
        if (this.isStopped || this.userOwned.has(file) || !editor?.editor || editor.file?.path !== file.path) {
          return;
        }
        const view = editor instanceof MarkdownView ? editor : null;
        const override = view ? this.getFrontmatterOverride(view, true) : null;
        // Frontmatter override takes priority; fall back to the folder rule, then onCreate.
        // Override can be 'none' (explicit suppression) or null (not set — use setting).
        const templaterPosition = override ?? defaultPosition(this.cursorSettings, file.path, true);
        this.log('Templater defer resolved', { override, templaterPosition });
        if (templaterPosition === 'title') {
          this.setCursorPosition(editor, templaterPosition);
        } else if (templaterPosition !== 'none') {
          this.watchAndRedirect(file, templaterPosition);
        }
      }, TEMPLATER_DEFER_MS);
      return;
    }

    const position = isNew
      ? this.resolvePositionForNew(file)
      : this.resolvePositionForOpen(file);

    this.log('resolved position:', position, '| settings onCreate:', this.cursorSettings.onCreate, 'onOpen:', this.cursorSettings.onOpen);

    if (position === 'none') {
      return;
    }

    if (isNew) {
      this.watchAndRedirect(file, position);
    } else {
      // Existing notes have no async initialization — apply immediately.
      const editor = this.app.workspace.activeEditor;
      if (!editor?.editor || editor.file?.path !== file.path) {
        this.log('activeEditor mismatch on open, skipping');
        return;
      }
      this.setCursorPosition(editor, position);
    }
  }

  public isExcluded(file: TFile): boolean {
    return this.cursorSettings.excludedFolders.some((folder) => isInFolder(file.path, folder));
  }

  public isNewlyCreated(file: TFile): boolean {
    return (Date.now() - file.stat.ctime) <= NEW_FILE_TTL_MS;
  }

  public log(...args: unknown[]): void {
    if (this.cursorSettings.debugMode) {
      // eslint-disable-next-line obsidian-dev-toolkit/prefer-active-window -- One console for all debug output, whichever window has focus.
      window.console.debug('[CursorControl]', ...args);
    }
  }

  public readFrontmatterKey(view: MarkdownView, key: string): CursorPositionOrNone | null {
    const editor = view.editor;
    if (editor.lineCount() < FRONTMATTER_MIN_LINES || editor.getLine(0).trim() !== '---') {
      return null;
    }
    const escapedKey = key.replaceAll('-', String.raw`\-`);
    const pattern = new RegExp(String.raw`^${escapedKey}:\s*["']?([^"'\s]+)["']?`);
    for (let i = 1; i < editor.lineCount(); i++) {
      const line = editor.getLine(i);
      if (line.trim() === '---') {
        break;
      }
      const match = pattern.exec(line);
      if (match) {
        const value = match[1] as CursorPositionOrNone;
        if (VALID_FRONTMATTER_VALUES.has(value)) {
          return value;
        }
      }
    }
    return null;
  }

  public resolvePositionForNew(file: TFile): CursorPositionOrNone {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (view?.file?.path === file.path) {
      const override = this.getFrontmatterOverride(view, true);
      if (override !== null) {
        return override;
      }
    }
    return defaultPosition(this.cursorSettings, file.path, true);
  }

  public resolvePositionForOpen(file: TFile): CursorPositionOrNone {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (view?.file?.path === file.path) {
      const override = this.getFrontmatterOverride(view, false);
      if (override !== null) {
        return override;
      }
    }
    return defaultPosition(this.cursorSettings, file.path, false);
  }

  public retryCursor(file: TFile, position: CursorPosition, retriesLeft: number, generation = this.retryGeneration): void {
    if (retriesLeft <= 0) {
      return;
    }

    window.setTimeout(() => {
      if (this.isStopped || generation !== this.retryGeneration) {
        return;
      }
      const fresh = this.app.workspace.activeEditor;

      // Editor not ready yet — keep watching rather than giving up.
      if (!fresh) {
        this.retryCursor(file, position, retriesLeft - 1, generation);
        return;
      }

      // A different file became active — the user navigated away, stop.
      if (!fresh.editor || fresh.file?.path !== file.path) {
        return;
      }

      const view = this.app.workspace.getActiveViewOfType(MarkdownView);
      const titleEl = view?.containerEl.querySelector<HTMLElement>('.inline-title');
      const titleHasFocus = !!titleEl && titleEl.ownerDocument.activeElement === titleEl;

      // If title-highlighted was successfully applied and the user has since
      // Collapsed or changed the selection, they're actively editing — stop.
      if (position === 'title-highlighted' && titleHasFocus) {
        const sel = titleEl.ownerDocument.getSelection();
        const stillFullySelected = sel !== null && !sel.isCollapsed && sel.toString() === titleEl.textContent;
        if (!stillFullySelected) {
          return;
        }
      }

      // For body/end we want the editor focused, not the title.
      // For title-highlighted we want the title focused.
      const wrong = position === 'title-highlighted' ? !titleHasFocus : titleHasFocus;
      if (wrong) {
        this.log('retryCursor fixing focus', { position, retriesLeft, titleHasFocus });
        this.setCursorPosition(fresh, position);
      }

      // Always keep watching for the full window — Obsidian can steal focus multiple
      // Times during init, and stopping early when it looks correct loses to a later steal.
      this.retryCursor(file, position, retriesLeft - 1, generation);
    }, RETRY_DELAY_MS);
  }

  public setCursorPosition(editorInfo: MarkdownFileInfo, position: CursorPosition): void {
    const ed = editorInfo.editor;
    if (!ed) {
      return;
    }

    try {
      if (position === 'title' || position === 'title-highlighted') {
        const view = editorInfo instanceof MarkdownView
          ? editorInfo
          : this.app.workspace.getActiveViewOfType(MarkdownView);

        if (view) {
          view.leaf.setEphemeralState({ rename: position === 'title-highlighted' ? 'all' : 'end' });
          const titleEl = view.containerEl.querySelector<HTMLElement>('.inline-title');
          if (!titleEl) {
            ed.focus();
            ed.setCursor(this.getBodyStart(editorInfo));
            return;
          }
          const editor = ed;
          const titleElement = titleEl;
          // In a pop-out window this is not the main window's document.
          const doc = titleElement.ownerDocument;
          titleElement.focus();
          if (position === 'title-highlighted') {
            const sel = doc.getSelection();
            if (sel) {
              const range = doc.createRange();
              range.selectNodeContents(titleElement);
              sel.removeAllRanges();
              sel.addRange(range);
            }

            // If a separator is configured, intercept the first keypress: if it
            // Matches the separator's leading character, append the full separator
            // To the title instead of replacing the selected text.
            const separator = this.cursorSettings.titleSeparator;
            const bodyKey = this.cursorSettings.titleBodyKey;

            if (separator || bodyKey) {
              // Remove any listener from a previous retry to avoid stacking duplicates.
              this.titleCleanup?.();
              const getBodyStart = this.getBodyStart.bind(this);

              function cleanup(): void {
                titleElement.removeEventListener('keydown', onKeyDown);
                titleElement.removeEventListener('beforeinput', onBeforeInput);
              }

              // Keydown handles non-printable bodyKeys (e.g. Enter) and aborts
              // It aborts on non-matching printable keys.
              // A single-character bodyKey/separator value uses beforeinput.
              // On iOS, keydown ignores e.preventDefault() for printable characters.
              // Beforeinput handles those cases instead.
              function onKeyDown(e: KeyboardEvent): void {
                if (e.key === 'Unidentified' || e.key === 'Process') {
                  return;
                }

                if (e.key.length === 1) {
                  // Single-char key: beforeinput will handle separator/bodyKey.
                  // If it's neither, the user started typing — stop intercepting.
                  if (e.key !== separator[0] && (!bodyKey || e.key !== bodyKey)) {
                    cleanup();
                  }
                  return;
                }

                // Multi-char key (Enter, Tab, …) — handle here.
                if (bodyKey && e.key === bodyKey) {
                  e.preventDefault();
                  editor.focus();
                  editor.setCursor(getBodyStart(editorInfo));
                  cleanup();
                }
              }

              // Beforeinput fires just before text insertion and e.preventDefault()
              // It is reliably honored on iOS for printable characters.
              function onBeforeInput(e: InputEvent): void {
                if (e.inputType !== 'insertText' || !e.data) {
                  return;
                }

                if (separator.length > 0 && e.data === separator[0]) {
                  e.preventDefault();
                  doc.getSelection()?.collapseToEnd();
                  // Deprecated, but still the reliable way to insert text into a
                  // Contenteditable so that Obsidian sees the edit.
                  (doc as TextCommandDocument).execCommand('insertText', false, separator);
                  cleanup();
                  return;
                }

                if (bodyKey && e.data === bodyKey) {
                  e.preventDefault();
                  editor.focus();
                  editor.setCursor(getBodyStart(editorInfo));
                  cleanup();
                  return;
                }

                // User typed something else — stop intercepting.
                cleanup();
              }

              titleElement.addEventListener('keydown', onKeyDown);
              titleElement.addEventListener('beforeinput', onBeforeInput);
              this.titleCleanup = cleanup;
            }
          }
        }
        return;
      }

      if (position === 'body') {
        ed.focus();
        ed.setCursor(this.getBodyStart(editorInfo));
        return;
      }

      // Position === 'end'
      const lastLine = Math.max(0, ed.lineCount() - 1);
      ed.focus();
      ed.setCursor({ ch: ed.getLine(lastLine).length, line: lastLine });
    } catch (error) {
      if (error instanceof RangeError) {
        this.log('setCursorPosition: RangeError suppressed (doc not ready)', { err: error, position });
        return;
      }
      throw error;
    }
  }

  public templaterWillProcess(file: TFile): boolean {
    // eslint-disable-next-line no-restricted-syntax, obsidian-dev-toolkit/no-local-obsidian-internals -- Local view of an internal Obsidian property.
    type AppWithPlugins = { readonly plugins?: ObsidianPluginsRecord } & typeof this.app;
    const obsidianApp = this.app as AppWithPlugins;
    const plugin = obsidianApp.plugins?.plugins?.['templater-obsidian'];
    if (!plugin) {
      return false;
    }
    if (plugin.templater?.files_with_pending_templates?.has(file.path)) {
      return true;
    }
    const local = this.app.loadLocalStorage(TEMPLATER_LOCAL_SETTINGS_KEY) as null | TemplaterPluginSettings;
    return plugin.settings?.trigger_on_file_creation ?? local?.trigger_on_file_creation ?? false;
  }

  // Apply immediately, then watch for the full init window and reapply whenever
  // Obsidian steals focus back to the inline title.
  public watchAndRedirect(file: TFile, position: CursorPosition): void {
    this.retryGeneration += 1;
    if (position === 'title') {
      // Obsidian's default for new notes is already cursor-at-title-end.
      return;
    }

    if (position === 'title-highlighted') {
      this.highlightedFile = file;
    }

    const editor = this.app.workspace.activeEditor;
    this.log('watchAndRedirect', { editorFile: editor?.file?.path ?? null, editorReady: !!editor?.editor, position });
    if (editor?.editor && editor.file?.path === file.path) {
      this.setCursorPosition(editor, position);
    }

    const maxRetries = Platform.isMobileApp ? MAX_RETRIES_MOBILE : MAX_RETRIES_DESKTOP;
    this.retryCursor(file, position, maxRetries);
  }

  // Stops placing the cursor in a new note once the user types or clicks, and
  // remembers what they type into its title.
  public watchForUserInput(file: TFile): void {
    this.inputCleanup?.();
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const titleEl = view?.containerEl.querySelector<HTMLElement>('.inline-title');
    // In a pop-out window this is not the main window's document.
    // eslint-disable-next-line obsidian-dev-toolkit/prefer-active-window -- Fallback before the view exists.
    const doc = titleEl?.ownerDocument ?? window.document;
    const oldName = file.basename;
    const takeOver = (inputEvent: Event): void => {
      const { ctrlKey, key, metaKey } = inputEvent as Partial<KeyboardEvent>;
      if (key !== undefined && MODIFIER_KEYS.has(key)) {
        return;
      }
      const isFirst = !this.userOwned.has(file);
      this.userOwned.add(file);
      this.retryGeneration += 1;
      this.highlightedFile = null;

      // A click says where the user wants to be.
      if (inputEvent.type === 'pointerdown') {
        this.stopWatchingNewFile();
        return;
      }

      if (titleEl && key?.length === 1 && !ctrlKey && !metaKey) {
        if (inputEvent.target === titleEl) {
          // A key that types must not land in front of a freshly renamed title.
          this.moveCaretFromStartToEnd(titleEl);
        } else if (isFirst && defaultPosition(this.cursorSettings, file.path, true) === 'title-highlighted') {
          // Typed before the title was ready for it.
          titleEl.focus();
          doc.getSelection()?.selectAllChildren(titleEl);
          const separator = this.cursorSettings.titleSeparator;
          if (key === separator[0]) {
            // As once highlighted: the separator follows the name.
            inputEvent.preventDefault();
            doc.getSelection()?.collapseToEnd();
            (doc as TextCommandDocument).execCommand('insertText', false, separator);
          }
        }
      }
    };
    const remember = (inputEvent: Event): void => {
      if (titleEl && inputEvent.target === titleEl) {
        this.typed = { file, oldName, text: titleEl.textContent };
      }
    };
    for (const type of USER_INPUT_EVENTS) {
      doc.addEventListener(type, takeOver, { capture: true });
    }
    doc.addEventListener('input', remember, { capture: true });
    this.inputCleanup = (): void => {
      for (const type of USER_INPUT_EVENTS) {
        doc.removeEventListener(type, takeOver, { capture: true });
      }
      doc.removeEventListener('input', remember, { capture: true });
    };
  }

  protected override async onloadImpl(): Promise<void> {
    await super.onloadImpl();
    this.settingsComponent = this.addChild(new PluginSettingsComponent(this));
    // Replaces the library's own empty one, which would read data.json too.
    this.pluginSettingsComponent = this.settingsComponent;
    // The handlers below read the settings, so wait for data.json. This rejects
    // on an unreadable file, where `whenLoadedFromFile` would never settle.
    await this.settingsComponent.loadWithPromises();
    this.addChild(
      new PluginSettingsTabComponent({
        plugin: this,
        pluginSettingsTab: new PluginSettingsTab(this, this.settingsComponent),
        // The library's update notice and its settings section.
        shouldShowChangelogNotice: false
      })
    );
    this.register(() => {
      this.isStopped = true;
      this.clearTitleListeners();
    });
    this.registerEvent(
      this.app.workspace.on('file-open', this.handleFileOpen.bind(this))
    );
    this.registerEvent(
      this.app.vault.on('rename', this.handleRename.bind(this))
    );
  }

  // A template that renames a new note redraws its title and drops the highlight.
  private handleRename(file: TAbstractFile): void {
    const current = this.app.workspace.activeEditor?.file;
    if (current && file === current && this.userOwned.has(current) && this.isNewlyCreated(current)) {
      const typed = this.typed;
      this.typed = null;
      if (typed?.file !== current) {
        this.keepTypingAtTitleEnd(current);
        return;
      }
      // A name that already holds the typed text is the user's own rename.
      const added = (typed.text.startsWith(typed.oldName) ? typed.text.slice(typed.oldName.length) : typed.text).trim();
      if (added === '' ? typed.text !== typed.oldName : !current.basename.includes(added)) {
        this.restoreTypedTitle(typed, TITLE_POLLS);
      }
      return;
    }

    const highlighted = this.highlightedFile;
    if (file !== highlighted || !this.isNewlyCreated(highlighted) || this.isExcluded(highlighted)) {
      return;
    }

    // Wait for Obsidian to redraw the title.
    window.setTimeout(() => {
      if (this.isStopped || this.highlightedFile !== highlighted || this.app.workspace.activeEditor?.file !== highlighted) {
        return;
      }
      this.watchAndRedirect(highlighted, 'title-highlighted');
    }, RETRY_DELAY_MS);
  }

  // The user was already typing when a template renamed the note.
  private keepTypingAtTitleEnd(file: TFile): void {
    window.setTimeout(() => {
      const titleEl = this.titleOf(file);
      if (titleEl) {
        this.moveCaretFromStartToEnd(titleEl);
      }
    }, RETRY_DELAY_MS);
  }

  private moveCaretFromStartToEnd(titleEl: HTMLElement): void {
    const doc = titleEl.ownerDocument;
    const selection = doc.getSelection();
    if (doc.activeElement === titleEl && selection?.isCollapsed && selection.anchorOffset === 0) {
      selection.selectAllChildren(titleEl);
      selection.collapseToEnd();
    }
  }

  // Puts what was typed onto the new name, once Obsidian has drawn it.
  private restoreTypedTitle(typed: TypedTitle, pollsLeft: number): void {
    window.setTimeout(() => {
      const titleEl = this.titleOf(typed.file);
      if (!titleEl) {
        return;
      }
      const newName = typed.file.basename;
      if (titleEl.textContent !== newName) {
        if (pollsLeft > 0) {
          this.restoreTypedTitle(typed, pollsLeft - 1);
        }
        return;
      }

      const doc = titleEl.ownerDocument;
      const previousFocus = doc.activeElement as HTMLElement | null;
      titleEl.focus();
      doc.getSelection()?.selectAllChildren(titleEl);
      const title = typed.text.startsWith(typed.oldName) ? newName + typed.text.slice(typed.oldName.length) : typed.text;
      (doc as TextCommandDocument).execCommand('insertText', false, title);
      // The user may already have moved on to the body.
      if (previousFocus !== titleEl) {
        previousFocus?.focus();
      }
    }, TITLE_POLL_MS);
  }

  private stopWatchingNewFile(): void {
    this.inputCleanup?.();
    this.inputCleanup = null;
    this.highlightedFile = null;
    this.typed = null;
  }

  private titleOf(file: TFile): HTMLElement | null {
    if (this.isStopped || this.app.workspace.activeEditor?.file !== file) {
      return null;
    }
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    return view?.containerEl.querySelector<HTMLElement>('.inline-title') ?? null;
  }
}
