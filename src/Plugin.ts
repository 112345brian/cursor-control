import type {
  MarkdownFileInfo,
  TFile
} from 'obsidian';

import {
  MarkdownView,
  normalizePath,
  Platform
} from 'obsidian';
import { PluginBase } from 'obsidian-dev-utils/obsidian/plugin/plugin-base';

import type {
  CursorPosition,
  CursorPositionOrNone
} from './PluginSettings.ts';
import type { PluginTypes } from './PluginTypes.ts';

import { PluginSettingsManager } from './PluginSettingsManager.ts';
import { PluginSettingsTab } from './PluginSettingsTab.ts';

const NEW_FILE_TTL_MS = 5_000;
const TEMPLATER_DEFER_MS = 350;
// Inspired by obsidian-last-position: apply, verify, retry if wrong.
// Mobile Obsidian initializes more slowly so we give it a longer window.
const MAX_RETRIES_DESKTOP = 10; //  10 × 100 ms = 1 s
const MAX_RETRIES_MOBILE = 20; //  20 × 100 ms = 2 s
const RETRY_DELAY_MS = 100;
// Frontmatter requires at least an opening --- and one closing line.
const FRONTMATTER_MIN_LINES = 2;

const VALID_FRONTMATTER_VALUES: readonly CursorPositionOrNone[] = [
  'body',
  'end',
  'none',
  'title',
  'title-highlighted'
];

interface EditorPosition {
  ch: number;
  line: number;
}

interface ObsidianPluginsRecord {
  plugins?: Record<string, TemplaterPlugin>;
}

// Internal Obsidian plugin shape we need to inspect for Templater detection.
interface TemplaterPlugin {
  settings?: TemplaterPluginSettings;
  templater?: TemplaterPluginCore;
}

interface TemplaterPluginCore {
  files_with_pending_templates?: Set<string>;
}

interface TemplaterPluginSettings {
  trigger_on_file_creation?: boolean;
}

/** `Document.execCommand` without its deprecation marker. */
interface TextCommandDocument {
  execCommand(commandId: string, showUI: boolean, value: string): boolean;
}

export class Plugin extends PluginBase<PluginTypes> {
  // Removes the listener that stops the retry chain when the user types in the title.
  private abortCleanup: (() => void) | null = null;
  private isStopped = false;
  private readonly retryAborted = new Set<string>();
  // Removes the separator/body-key listeners from the title element, which
  // Obsidian reuses from note to note.
  private titleCleanup: (() => void) | null = null;

  public clearTitleListeners(): void {
    this.abortCleanup?.();
    this.abortCleanup = null;
    this.titleCleanup?.();
    this.titleCleanup = null;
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
    const activeEditor = this.app.workspace.activeEditor;
    this.log('file-open', { activeEditor: activeEditor?.file?.path ?? null, ctime: file.stat.ctime, isNew, now: Date.now(), path: file.path });

    // Templater writes template content after its own 300 ms delay.
    // Defer past that so we read the final frontmatter and only apply
    // If the template explicitly declares a cursor-position key.
    if (isNew && this.templaterWillProcess(file)) {
      this.log('deferring for Templater');
      window.setTimeout(() => {
        const editor = this.app.workspace.activeEditor;
        if (this.isStopped || !editor?.editor || editor.file?.path !== file.path) {
          return;
        }
        const view = editor instanceof MarkdownView ? editor : null;
        const override = view ? this.getFrontmatterOverride(view, true) : null;
        // Frontmatter override takes priority; fall back to the onCreate setting.
        // Override can be 'none' (explicit suppression) or null (not set — use setting).
        const templaterPosition = override ?? this.settings.onCreate;
        this.log('Templater defer resolved', { override, templaterPosition });
        if (templaterPosition !== 'none') {
          this.setCursorPosition(editor, templaterPosition);
        }
      }, TEMPLATER_DEFER_MS);
      return;
    }

    const position = isNew
      ? this.resolvePositionForNew(file)
      : this.resolvePositionForOpen(file);

    this.log('resolved position:', position, '| settings onCreate:', this.settings.onCreate, 'onOpen:', this.settings.onOpen);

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
    return this.settings.excludedFolders.some((folder) => {
      const trimmed = folder.trim();
      const normalized = trimmed ? normalizePath(trimmed) : '';
      if (!normalized || normalized === '/') {
        return false;
      }
      return file.path === normalized || file.path.startsWith(`${normalized}/`);
    });
  }

  public isNewlyCreated(file: TFile): boolean {
    return (Date.now() - file.stat.ctime) <= NEW_FILE_TTL_MS;
  }

  public log(...args: unknown[]): void {
    if (this.settings.debugMode) {
      console.debug('[CursorControl]', ...args);
    }
  }

  public readFrontmatterKey(view: MarkdownView, key: string): CursorPositionOrNone | null {
    const editor = view.editor;
    if (editor.lineCount() < FRONTMATTER_MIN_LINES || editor.getLine(0).trim() !== '---') {
      return null;
    }
    const escapedKey = key.replace(/-/g, '\\-');
    const pattern = new RegExp(`^${escapedKey}:\\s*["']?([^"'\\s]+)["']?`);
    for (let i = 1; i < editor.lineCount(); i++) {
      const line = editor.getLine(i);
      if (line.trim() === '---') {
        break;
      }
      const match = pattern.exec(line);
      if (match) {
        const value = match[1] as CursorPositionOrNone;
        if (VALID_FRONTMATTER_VALUES.includes(value)) {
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
    return this.settings.onCreate;
  }

  public resolvePositionForOpen(file: TFile): CursorPositionOrNone {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (view?.file?.path === file.path) {
      const override = this.getFrontmatterOverride(view, false);
      if (override !== null) {
        return override;
      }
    }
    return this.settings.onOpen;
  }

  public retryCursor(file: TFile, position: CursorPosition, retriesLeft: number): void {
    if (retriesLeft <= 0 || this.retryAborted.has(file.path)) {
      this.retryAborted.delete(file.path);
      return;
    }

    window.setTimeout(() => {
      if (this.isStopped) {
        return;
      }
      const fresh = this.app.workspace.activeEditor;

      // Editor not ready yet — keep watching rather than giving up.
      if (!fresh) {
        this.retryCursor(file, position, retriesLeft - 1);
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
      this.retryCursor(file, position, retriesLeft - 1);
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
            const separator = this.settings.titleSeparator;
            const bodyKey = this.settings.titleBodyKey;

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
    } catch (err) {
      if (err instanceof RangeError) {
        this.log('setCursorPosition: RangeError suppressed (doc not ready)', { err, position });
        return;
      }
      throw err;
    }
  }

  public templaterWillProcess(file: TFile): boolean {
    type AppWithPlugins = { plugins?: ObsidianPluginsRecord } & typeof this.app;
    const obsidianApp = this.app as AppWithPlugins;
    const plugin = obsidianApp.plugins?.plugins?.['templater-obsidian'];
    if (!plugin) {
      return false;
    }
    return (plugin.templater?.files_with_pending_templates?.has(file.path) ?? false)
      || (plugin.settings?.trigger_on_file_creation ?? false);
  }

  // Apply immediately, then watch for the full init window and reapply whenever
  // Obsidian steals focus back to the inline title.
  public watchAndRedirect(file: TFile, position: CursorPosition): void {
    // A note deleted and recreated at the same path must not inherit the abort.
    this.retryAborted.delete(file.path);
    if (position === 'title') {
      // Obsidian's default for new notes is already cursor-at-title-end.
      return;
    }

    const editor = this.app.workspace.activeEditor;
    this.log('watchAndRedirect', { editorFile: editor?.file?.path ?? null, editorReady: !!editor?.editor, position });
    if (editor?.editor && editor.file?.path === file.path) {
      this.setCursorPosition(editor, position);
    }

    if (position === 'title-highlighted') {
      const view = this.app.workspace.getActiveViewOfType(MarkdownView);
      const titleEl = view?.containerEl.querySelector<HTMLElement>('.inline-title');
      if (titleEl) {
        const abort = (): void => {
          this.retryAborted.add(file.path);
        };
        this.abortCleanup?.();
        titleEl.addEventListener('keydown', abort, { once: true });
        this.abortCleanup = (): void => {
          titleEl.removeEventListener('keydown', abort);
        };
      }
    }

    const maxRetries = Platform.isMobileApp ? MAX_RETRIES_MOBILE : MAX_RETRIES_DESKTOP;
    this.retryCursor(file, position, maxRetries);
  }

  protected override createSettingsManager(): PluginSettingsManager {
    return new PluginSettingsManager(this);
  }

  protected override createSettingsTab(): null | PluginSettingsTab {
    return new PluginSettingsTab(this);
  }

  protected override async onloadImpl(): Promise<void> {
    await super.onloadImpl();
    this.register(() => {
      this.isStopped = true;
      this.clearTitleListeners();
    });
    this.registerEvent(
      this.app.workspace.on('file-open', this.handleFileOpen.bind(this))
    );
  }
}
