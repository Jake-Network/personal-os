import { type Editor, Extension, type Range } from '@tiptap/core';
import { PluginKey } from '@tiptap/pm/state';
import { Suggestion } from '@tiptap/suggestion';

import { filterSlashItems, SLASH_ITEMS, type SlashItem } from './slash-items';
import { inCode, type MenuView, suggestionMenu } from './suggestion-menu';
import { type EditorBridge } from './types';

export const slashMenuKey = new PluginKey('slashMenu');

/** '/' opens the block menu: grouped while the query is empty, best matches first once something is typed. */
export function createSlashMenu(bridge: EditorBridge) {
  return Extension.create({
    name: 'slashMenu',
    addProseMirrorPlugins() {
      return [
        Suggestion<SlashItem, SlashItem>({
          editor: this.editor,
          pluginKey: slashMenuKey,
          char: '/',
          allow: ({ state, range }) => !inCode(state, range.from),
          items: ({ query }) => filterSlashItems(SLASH_ITEMS, query, bridge.callbacks),
          command: ({ editor, range, props }: { editor: Editor; range: Range; props: SlashItem }) => {
            editor.chain().focus().deleteRange(range).run();
            props.run({ editor, bridge });
          },
          render: suggestionMenu<SlashItem, SlashItem>({
            id: 'slash-menu',
            label: '블록 종류',
            view: ({ items, query, loading }): MenuView<SlashItem> => {
              const entry = (item: SlashItem) => ({ item, icon: item.icon, label: item.label, description: item.description, hint: item.hint });
              const message = loading ? '' : '일치하는 블록이 없습니다';
              if (query.trim()) return { sections: [{ entries: items.map(entry) }], message };
              const groups = [...new Set(items.map(item => item.group))];
              return { sections: groups.map(group => ({ title: group, entries: items.filter(item => item.group === group).map(entry) })), message };
            },
          }),
        }),
      ];
    },
  });
}
