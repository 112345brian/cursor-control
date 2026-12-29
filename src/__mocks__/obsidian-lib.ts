// Stub for the obsidian-lib plugin base, which needs a running app.
import { Plugin } from './obsidian.ts';

export class PluginBase extends Plugin {
  public addChild<T extends { load: () => void }>(child: T): T {
    child.load();
    return child;
  }

  public loadData(): Promise<unknown> {
    return Promise.resolve(null);
  }

  public on(): unknown {
    return { asyncEventSource: { offref: (): void => {} } };
  }

  public saveData(_data: unknown): Promise<void> {
    return Promise.resolve();
  }

  protected async onloadImpl(): Promise<void> {}
}

export class PluginSettingsTabBase {
  public constructor(_params: unknown) {}
  public update(): void {}
}

export class PluginSettingsTabComponent {
  public constructor(_params: unknown) {}
  public load(): void {}
}
