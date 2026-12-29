import type {
  Plugin,
  Setting,
  SettingDefinitionItem
} from 'obsidian';

import { PluginSettingsTabBase } from '@mnaoumov/obsidian-lib/plugin/plugin-settings-tab';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';

import type { FolderRule } from './FolderRules.ts';
import type { PluginSettings } from './PluginSettings.ts';
import type { PluginSettingsComponent } from './PluginSettingsComponent.ts';

import {
  EMPTY_RULE,
  isInFolder
} from './FolderRules.ts';

const POSITION_OPTIONS = {
  'body': 'Beginning of the body',
  'end': 'End of the note',
  'title': 'At the title',
  'title-highlighted': 'Title highlighted (typing overwrites it)'
};

const RULE_CREATE_OPTIONS = { inherit: 'Use the general setting', ...POSITION_OPTIONS };
const RULE_OPEN_OPTIONS = { inherit: 'Use the general setting', none: 'None (don\'t move cursor)', ...POSITION_OPTIONS };
interface RuleKey {
  readonly field: keyof FolderRule;
  readonly index: number;
}

const RULE_KEY_PATTERN = /^folderRules\.(?<index>\d+)\.(?<field>folder|onCreate|onOpen)$/;

type TextKey = 'titleBodyKey' | 'titleSeparator';

export class PluginSettingsTab extends PluginSettingsTabBase<PluginSettings> {
  private readonly settingsComponent: PluginSettingsComponent;

  public constructor(plugin: Plugin, settingsComponent: PluginSettingsComponent) {
    super({ plugin, pluginSettingsComponent: settingsComponent });
    this.settingsComponent = settingsComponent;
  }

  public async addFolderRule(): Promise<void> {
    await this.editRules((rules) => [...rules, EMPTY_RULE]);
  }

  public async deleteFolderRule(index: number): Promise<void> {
    await this.editRules((rules) => rules.filter((_rule, i) => i !== index));
  }

  public override getControlValue(key: string): unknown {
    const ruleKey = parseRuleKey(key);
    if (ruleKey) {
      return this.settingsComponent.settings.folderRules[ruleKey.index]?.[ruleKey.field];
    }
    const value: unknown = this.settingsComponent.settings[key as keyof PluginSettings];
    // One excluded folder per line.
    return Array.isArray(value) ? value.join('\n') : value;
  }

  public override getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        heading: 'Cursor position',
        items: [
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
          }
        ],
        type: 'group'
      },
      {
        heading: 'Folder rules',
        items: [
          {
            action: (): void => {
              invokeAsyncSafely(() => this.addFolderRule());
            },
            desc: 'Give a folder and its subfolders their own cursor positions. The deepest matching folder wins.',
            name: 'Add folder rule'
          }
        ],
        type: 'group'
      },
      ...this.settingsComponent.settings.folderRules.map((rule, index) => this.folderRuleGroup(rule, index)),
      {
        heading: 'Highlighted title',
        items: [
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
          }
        ],
        type: 'group'
      },
      {
        heading: 'Exclusions',
        items: [
          {
            control: { key: 'excludedFolders', placeholder: 'Templates', type: 'textarea' },
            desc: 'Notes inside these folders will never have their cursor moved. '
              + 'One folder path per line. Example: Templates',
            name: 'Excluded folders'
          }
        ],
        type: 'group'
      }
    ];
  }

  public override async setControlValue(key: string, value: unknown): Promise<void> {
    const ruleKey = parseRuleKey(key);
    if (ruleKey) {
      await this.editRules((rules) => rules.map((rule, i) => i === ruleKey.index ? { ...rule, [ruleKey.field]: value } : rule));
      return;
    }
    const stored = key === 'excludedFolders'
      ? String(value).split('\n').filter((line) => line.trim() !== '')
      : value;
    await this.settingsComponent.editAndSave((settings) => {
      Object.assign(settings, { [key]: stored });
    });
  }

  private async editRules(edit: (rules: FolderRule[]) => FolderRule[]): Promise<void> {
    const shown = this.headings();
    await this.settingsComponent.editAndSave((settings) => {
      settings.folderRules = edit([...settings.folderRules]);
    });
    // Redraw only when a rule's heading or the number of rules changed.
    if (this.headings() !== shown) {
      this.update();
    }
  }

  private folderProblem(rule: Readonly<FolderRule>): string {
    const folder = rule.folder.trim();
    if (!folder) {
      return 'This rule does nothing until you choose a folder.';
    }
    const isExcluded = this.settingsComponent.settings.excludedFolders.some((excluded) => isInFolder(folder, excluded));
    return isExcluded ? 'This rule does nothing, because the folder is excluded below.' : '';
  }

  private folderRuleGroup(rule: Readonly<FolderRule>, index: number): SettingDefinitionItem {
    const key = `folderRules.${String(index)}`;
    return {
      extraButtons: [(button): void => {
        button.setIcon('trash-2').setTooltip('Delete rule').onClick(() => {
          invokeAsyncSafely(() => this.deleteFolderRule(index));
        });
      }],
      heading: rule.folder.trim() || 'New rule',
      id: key,
      items: [
        {
          control: { key: `${key}.folder`, placeholder: 'Choose a folder', type: 'folder' },
          desc: this.folderProblem(rule),
          name: 'Folder'
        },
        {
          control: { key: `${key}.onCreate`, options: RULE_CREATE_OPTIONS, type: 'dropdown' },
          name: 'On note creation'
        },
        {
          control: { key: `${key}.onOpen`, options: RULE_OPEN_OPTIONS, type: 'dropdown' },
          name: 'On note open'
        }
      ],
      type: 'group'
    };
  }

  private headings(): string {
    return JSON.stringify(this.settingsComponent.settings.folderRules.map((rule) => rule.folder));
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

function parseRuleKey(key: string): null | RuleKey {
  const groups = RULE_KEY_PATTERN.exec(key)?.groups;
  return groups ? { field: groups['field'] as keyof FolderRule, index: Number(groups['index']) } : null;
}

function showSpaces(value: string): string {
  return value.replaceAll(' ', '␣');
}
