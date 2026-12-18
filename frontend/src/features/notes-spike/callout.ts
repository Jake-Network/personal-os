import { type JSONContent, mergeAttributes, Node } from '@tiptap/core';

import { asBlocks } from './markdown-blocks';

export const CALLOUT_KINDS = ['note', 'tip', 'warning'] as const;
export type CalloutKind = (typeof CALLOUT_KINDS)[number];

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    callout: {
      setCallout: (kind?: CalloutKind) => ReturnType;
    };
  }
}

/** Pasted HTML can name any kind; one outside the list would export as `> [!KIND]` and come back as a plain quote. */
const asKind = (value: unknown): CalloutKind => (CALLOUT_KINDS.includes(value as CalloutKind) ? (value as CalloutKind) : 'note');

const HEAD = /^> ?\[!(NOTE|TIP|WARNING)\][ \t]*(?:\n|$)((?:>[^\n]*(?:\n|$))*)/;

/** Callout block. Markdown form is the GitHub alert: `> [!NOTE]` followed by quoted lines. */
export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,

  addAttributes() {
    return {
      kind: {
        default: 'note',
        parseHTML: element => asKind(element.getAttribute('data-callout')),
        renderHTML: ({ kind }) => ({ 'data-callout': kind }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-callout]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { class: 'callout' }), 0];
  },

  addCommands() {
    return {
      setCallout:
        (kind = 'note') =>
        ({ commands }) =>
          commands.wrapIn(this.name, { kind }),
    };
  },

  markdownTokenizer: {
    name: 'callout',
    level: 'block',
    start: src => src.search(/^> ?\[!(?:NOTE|TIP|WARNING)\]/m),
    tokenize(src, _tokens, lexer) {
      const match = HEAD.exec(src);
      if (!match) return undefined;
      const body = match[2].replace(/^> ?/gm, '');
      return { type: 'callout', raw: match[0], kind: match[1].toLowerCase(), tokens: lexer.blockTokens(body) };
    },
  },

  parseMarkdown: (token, helpers) => {
    const children = (helpers.parseBlockChildren ?? helpers.parseChildren)(token.tokens ?? []);
    return helpers.createNode('callout', { kind: token.kind }, asBlocks(children));
  },

  renderMarkdown: (node, helpers) => {
    const kind = asKind(node.attrs?.kind).toUpperCase();
    const body = (node.content ?? [])
      .map((child: JSONContent, index: number) => helpers.renderChild?.(child, index) ?? helpers.renderChildren([child]))
      .join('\n\n');
    const quoted = body.split('\n').map((line: string) => (line.trim() === '' ? '>' : `> ${line}`));
    return [`> [!${kind}]`, ...quoted].join('\n');
  },
});
