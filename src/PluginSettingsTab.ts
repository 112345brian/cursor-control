import type {
  Plugin,
  Setting,
  SettingDefinitionItem
} from 'obsidian';

import { PluginSettingsTabBase } from '@mnaoumov/obsidian-lib/plugin/plugin-settings-tab';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';

import type { PluginSettings } from './PluginSettings.ts';
import type { PluginSettingsComponent } from './PluginSettingsComponent.ts';

const POSITION_OPTIONS = {
  'body': 'Beginning of the body',
  'end': 'End of the note',
  'title': 'At the title',
  'title-highlighted': 'Title highlighted (typing overwrites it)'
};

type TextKey = 'titleBodyKey' | 'titleSeparator';

export class PluginSettingsTab extends PluginSettingsTabBase<PluginSettings> {
  private readonly settingsComponent: PluginSettingsComponent;

  public constructor(plugin: Plugin, settingsComponent: PluginSettingsComponent) {
    super({ plugin, pluginSettingsComponent: settingsComponent });
    this.settingsComponent = settingsComponent;
  }

  public override getControlValue(key: string): unknown {
    const value: unknown = this.settingsComponent.settings[key as keyof PluginSettings];
    // One excluded folder per line.
    return Array.isArray(value) ? value.join('\n') : value;
  }

  public override getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        desc: 'Only applies to "Title highlighted" mode. '
          + 'When the title is fully selected, pressing the first character of this string '
          + 'appends it instead of replacing the title. '
          + 'Example: a space gives "20260604 My Note", " - " gives "20260604 - My Note". '
          + 'Leave empty to disable.',
        name: 'Title separator',
        render: (setting: Setting): void => {
          this.renderVisibleSpaces(setting, 'titleSeparator', 'Space, " - ", "_", …');
        }
      },
      {
        desc: 'Only applies to "Title highlighted" mode. '
          + 'When the title is fully selected, pressing this key moves the cursor '
          + 'directly to the body. Example: Enter. Leave empty to disable.',
        name: 'Title → body key',
        render: (setting: Setting): void => {
          this.renderVisibleSpaces(setting, 'titleBodyKey', 'Example: enter key name');
        }
      },
      {
        control: { key: 'onCreate', options: POSITION_OPTIONS, type: 'dropdown' },
        desc: 'Where the cursor lands when a new note is created. '
          + 'Override per note with cursor-position-create: <value> in frontmatter '
          + '(or cursor-position: <value> as a fallback for both events).',
        name: 'On note creation'
      },
      {
        control: { key: 'onOpen', options: { none: 'None (don\'t move cursor)', ...POSITION_OPTIONS }, type: 'dropdown' },
        desc: 'Where the cursor lands when an existing note is opened. '
          + '"None" leaves the cursor wherever Obsidian puts it. '
          + 'Override per note with cursor-position-open: <value> in frontmatter.',
        name: 'On note open'
      },
      {
        control: { key: 'excludedFolders', placeholder: 'Templates', type: 'textarea' },
        desc: 'Notes inside these folders will never have their cursor moved. '
          + 'One folder path per line. Example: Templates',
        name: 'Excluded folders'
      }
    ];
  }

  public override async setControlValue(key: string, value: unknown): Promise<void> {
    const stored = key === 'excludedFolders'
      ? String(value).split('\n').filter((line) => line.trim() !== '')
      : value;
    await this.settingsComponent.editAndSave((settings) => {
      Object.assign(settings, { [key]: stored });
    });
  }

  /** A text field that shows spaces as ␣ while it is not being edited. */
  private renderVisibleSpaces(setting: Setting, key: TextKey, placeholder: string): void {
    setting.addText((text) => {
      text.setPlaceholder(placeholder)
        .setValue(showSpaces(this.settingsComponent.settings[key]))
        .onChange((value) => {
          invokeAsyncSafely(() => this.setControlValue(key, hideSpaces(value)));
        });
      text.inputEl.addEventListener('focus', () => {
        text.inputEl.value = hideSpaces(text.inputEl.value);
      });
      text.inputEl.addEventListener('blur', () => {
        text.inputEl.value = showSpaces(text.inputEl.value);
      });
    });
  }
}

function hideSpaces(value: string): string {
  return value.replaceAll('␣', ' ');
}

function showSpaces(value: string): string {
  return value.replaceAll(' ', '␣');
}
