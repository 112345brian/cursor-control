// Minimal stub of the Obsidian runtime module for unit tests.
// Only exports that are actually referenced at runtime (not just in types) need to be here.

export class MarkdownView {}
export class TFile {}
export class TAbstractFile {}
export class Plugin {
  public app: unknown;
  public manifest: unknown;
  public registerEvent(_ref: unknown): void {}
  public addSettingTab(_tab: unknown): void {}
}
export class PluginSettingTab {
  public containerEl = document.createElement('div');
  public constructor(public app?: unknown, _plugin?: unknown) {}
  public hide(): void {}
  public update(): void {}
}
export class Setting {}
export class Notice {
  public static messages: string[] = [];
  public constructor(message: string) {
    Notice.messages.push(message);
  }
}
export class Component {
  public _children: Component[] = [];
  public _loaded = false;
  private cleanups: (() => void)[] = [];
  public load(): void {
    this._loaded = true;
    this.onload();
  }
  public onload(): void {}
  public register(cleanup: () => void): void {
    this.cleanups.push(cleanup);
  }
  public unload(): void {
    this._loaded = false;
    for (const cleanup of this.cleanups.splice(0)) {
      cleanup();
    }
  }
}
export class Events {}
export class WorkspaceLeaf {}

export const Platform = {
  isMobile: false,
  isDesktop: true,
  isIosApp: false,
  isAndroidApp: false
};

export interface MarkdownFileInfo {
  editor: {
    focus(): void;
    getLine(n: number): string;
    lineCount(): number;
    setCursor(pos: unknown): void;
  } | null;
  file: { path: string } | null;
}

export function debounce(callback: () => unknown): { cancel: () => void; (): void } {
  return Object.assign(() => {
    callback();
  }, { cancel: (): void => {} });
}

export function normalizePath(path: string): string {
  return path.replace(/[\\/]+/g, '/').replace(/^\/+|\/+$/g, '').replace(/\u00A0/g, ' ').normalize('NFC') || '/';
}

// Obsidian's additions to DOM elements that the code under test reaches.
Object.assign(HTMLElement.prototype, {
  addClass(this: HTMLElement, ...classes: string[]): void {
    this.classList.add(...classes);
  }
});
