// Stub for the obsidian-dev-utils plugin base, which needs a running app.
import { Plugin } from './obsidian.ts';

export class PluginBase<_T> extends Plugin {
  protected settings: Record<string, unknown> = {};
  protected createSettingsManager(): unknown { return null; }
  protected createSettingsTab(): unknown { return null; }
  protected async onloadImpl(): Promise<void> {}
}
