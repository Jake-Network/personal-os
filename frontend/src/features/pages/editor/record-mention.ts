import { mergeAttributes, Node } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';

import { setIcon } from './icons';
import { type EditorBridge, mentionKey } from './types';

const LINK = /^\[((?:\\.|[^\]\\])+)\]\(pos:\/\/([a-z_]+)\/(\d+)\)/;

/**
 * Reference to a structured record (`{table, id}`). The label is a display hint only; the live value is
 * read from the record API when rendered, never copied into the document. Markdown form: `[label](pos://table/id)`.
 */
const isReference = (table: unknown, id: unknown) => typeof table === 'string' && /^[a-z_]+$/.test(table) && Number.isInteger(id) && Number(id) >= 0;

export const RecordMention = Node.create({
  name: 'recordMention',
  group: 'inline',
  inline: true,
  atom: true,

  addAttributes() {
    return {
      table: { default: '', parseHTML: element => element.getAttribute('data-table') ?? '', renderHTML: ({ table }) => ({ 'data-table': table }) },
      id: { default: 0, parseHTML: element => Number(element.getAttribute('data-id')), renderHTML: ({ id }) => ({ 'data-id': id }) },
      label: { default: '', parseHTML: element => element.getAttribute('data-label') ?? '', renderHTML: ({ label }) => ({ 'data-label': label }) },
    };
  },

  parseHTML() {
    // Pasted HTML can carry any attributes; only a well-formed reference becomes a mention.
    return [
      {
        tag: 'span[data-record-mention]',
        getAttrs: element => (isReference(element.getAttribute('data-table'), Number(element.getAttribute('data-id'))) ? null : false),
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-record-mention': '', class: 'record-mention' }), `@${node.attrs.label}`];
  },

  renderText({ node }) {
    return `@${node.attrs.label}`;
  },

  markdownTokenizer: {
    name: 'recordMention',
    level: 'inline',
    start: src => src.search(/\[(?:\\.|[^\]\\])+\]\(pos:\/\//),
    tokenize(src) {
      const match = LINK.exec(src);
      if (!match) return undefined;
      return { type: 'recordMention', raw: match[0], label: match[1].replace(/\\(.)/g, '$1'), table: match[2], id: Number(match[3]) };
    },
  },

  parseMarkdown: (token, helpers) => helpers.createNode('recordMention', { table: token.table, id: token.id, label: token.label }),

  renderMarkdown: node => {
    const { table, id } = node.attrs ?? {};
    // An empty label would make the link, and with it the reference, disappear on the way back.
    const label = (String(node.attrs?.label ?? '').trim() || String(table)).replace(/[\\[\]]/g, '\\$&');
    // A reference that cannot be written as a pos:// link is exported as its label only, never as raw attributes.
    return isReference(table, id) ? `[${label}](pos://${table}/${id})` : label;
  },
});

/**
 * The editor's mention: an inline chip with the record's icon and its current title. `mentionLabels` (live titles from
 * the caller) wins over the label stored in the document, which is only the title at the time of linking. A click, or
 * Enter while the chip is selected, calls `onOpenMention`.
 */
export function createRecordMentionView(bridge: EditorBridge) {
  return RecordMention.extend({
    addNodeView() {
      return ({ node: initial }) => {
        let node = initial;
        const dom = document.createElement('span');
        dom.className = 'record-mention';
        dom.setAttribute('data-record-mention', '');
        dom.setAttribute('role', 'link');
        const icon = document.createElement('span');
        icon.className = 'record-mention-icon';
        icon.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        label.className = 'record-mention-label';
        dom.append(icon, label);

        const render = () => {
          const { table, id } = node.attrs as { table: string; id: number };
          const key = mentionKey(table, id);
          const title = bridge.callbacks.mentionLabels?.[key] ?? (String(node.attrs.label ?? '').trim() || table);
          dom.setAttribute('data-table', table);
          dom.setAttribute('data-id', String(id));
          setIcon(icon, bridge.callbacks.mentionIcons?.[key] || (table === 'pages' ? 'page' : '↗'));
          label.textContent = title;
          dom.title = bridge.callbacks.onOpenMention ? `${title} 열기` : title;
        };
        render();
        const unwatch = bridge.watchMention(render);

        dom.addEventListener('click', event => {
          const open = bridge.callbacks.onOpenMention;
          if (!open) return;
          event.preventDefault();
          open({ table: String(node.attrs.table), id: Number(node.attrs.id) });
        });

        return {
          dom,
          update: next => {
            if (next.type !== node.type) return false;
            node = next;
            render();
            return true;
          },
          destroy: unwatch,
        };
      };
    },

    addKeyboardShortcuts() {
      return {
        Enter: () => {
          const { selection } = this.editor.state;
          const open = bridge.callbacks.onOpenMention;
          if (!open || !(selection instanceof NodeSelection) || selection.node.type.name !== this.name) return false;
          open({ table: String(selection.node.attrs.table), id: Number(selection.node.attrs.id) });
          return true;
        },
      };
    },
  });
}
