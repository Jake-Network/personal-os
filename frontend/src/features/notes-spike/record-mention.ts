import { mergeAttributes, Node } from '@tiptap/core';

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
