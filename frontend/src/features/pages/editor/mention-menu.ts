import { type Editor, Extension, type Range } from '@tiptap/core';
import { PluginKey } from '@tiptap/pm/state';
import { Suggestion } from '@tiptap/suggestion';

import { inCode, type MenuView, suggestionMenu } from './suggestion-menu';
import { type EditorBridge, type MentionTarget, mentionKey } from './types';

type MentionItem = { kind: 'target'; target: MentionTarget } | { kind: 'error' };

const MAX_RESULTS = 20;

function mentionPicker(editor: Editor, bridge: EditorBridge, char: '@' | '[[') {
  // Results of the previous query stay on screen while the next one loads, so the list does not flicker per keystroke.
  let shown: MentionItem[] = [];
  let session = -1;
  return Suggestion<MentionItem, MentionItem>({
    editor,
    pluginKey: new PluginKey(char === '@' ? 'pageMentionAt' : 'pageMentionBrackets'),
    char,
    // '[[' is unambiguous anywhere and page titles have spaces; '@' needs a space before it so e-mail addresses stay text.
    allowSpaces: char === '[[',
    allowedPrefixes: char === '[[' ? null : [' '],
    debounce: 150,
    allow: ({ state, range }) => Boolean(bridge.callbacks.searchPages) && !inCode(state, range.from),
    items: async ({ query }) => {
      const search = bridge.callbacks.searchPages;
      if (!search) return [];
      // '[[' links pages only (as in Notion); '@' also offers the structured records the caller knows.
      const records = char === '@' ? (bridge.callbacks.searchRecords?.(query.trim()) ?? []) : [];
      try {
        const found = await search(query.trim());
        return [...found.slice(0, MAX_RESULTS), ...records].map(target => ({ kind: 'target' as const, target }));
      } catch {
        // A failed page search still offers the records, with the failure said above them.
        return [{ kind: 'error' as const }, ...records.map(target => ({ kind: 'target' as const, target }))];
      }
    },
    command: ({ editor: current, range, props }: { editor: Editor; range: Range; props: MentionItem }) => {
      if (props.kind !== 'target') return;
      const { table, id, label } = props.target;
      current
        .chain()
        .focus()
        .insertContentAt(range, [
          { type: 'recordMention', attrs: { table, id, label } },
          { type: 'text', text: ' ' },
        ])
        .run();
    },
    render: suggestionMenu<MentionItem, MentionItem>({
      id: char === '@' ? 'mention-menu' : 'mention-menu-brackets',
      label: char === '@' ? '링크' : '페이지 링크',
      view: ({ items, loading, query, range }): MenuView<MentionItem> => {
        if (range.from !== session) {
          session = range.from;
          shown = [];
        }
        if (!loading) shown = items;
        const list = loading ? shown : items;
        const failed = list[0]?.kind === 'error';
        const groups = new Map<string, { item: MentionItem; icon: string; label: string; description?: string }[]>();
        for (const item of list) {
          if (item.kind !== 'target') continue;
          const key = mentionKey(item.target.table, item.target.id);
          const label = bridge.callbacks.mentionLabels?.[key] ?? (item.target.label || '제목 없음');
          const group = item.target.group ?? '페이지';
          const entry = { item, icon: item.target.icon || bridge.callbacks.mentionIcons?.[key] || 'page', label, description: item.target.detail ?? undefined };
          groups.set(group, [...(groups.get(group) ?? []), entry]);
        }
        const sections = [...groups].map(([title, entries]) => ({ title, entries }));
        const noun = char === '@' ? '항목' : '페이지';
        const message = failed
          ? '페이지를 검색하지 못했습니다. 잠시 뒤 다시 입력해 보세요.'
          : loading
            ? '검색 중…'
            : query.trim()
              ? `'${query.trim()}'와 일치하는 ${noun}이 없습니다`
              : `링크할 ${noun}이 없습니다`;
        return { sections, message, notice: failed && sections.length ? '페이지를 검색하지 못했습니다.' : undefined };
      },
    }),
  });
}

/** '@' and '[[' open a picker over the caller's `searchPages`; the choice is inserted as a page mention. */
export function createMentionMenu(bridge: EditorBridge) {
  return Extension.create({
    name: 'pageMentionMenu',
    addProseMirrorPlugins() {
      return [mentionPicker(this.editor, bridge, '@'), mentionPicker(this.editor, bridge, '[[')];
    },
  });
}
