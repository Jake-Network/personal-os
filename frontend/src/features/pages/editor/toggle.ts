import { type JSONContent } from '@tiptap/core';
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details';

import { asBlocks } from './markdown-blocks';

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unescapeHtml = (text: string) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

const OPEN = /^<details( open)?>\n<summary>([^\n]*)<\/summary>\n/;

/** Finds the `</details>` line that closes the block starting at `from`, skipping nested toggles and fenced code. */
function closingLine(lines: string[], from: number): number {
  let depth = 1;
  let fence: string | null = null;
  for (let i = from; i < lines.length; i += 1) {
    const line = lines[i].trim();
    const mark = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      continue;
    }
    if (mark) fence = mark;
    else if (/^<details( open)?>$/.test(line)) depth += 1;
    else if (line === '</details>') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Toggle block. The official Details extension has no markdown handlers, so the spike adds them:
 * `<details>`, a one-line `<summary>`, a blank line, the body as markdown, a blank line, `</details>`.
 */
export const Toggle = Details.extend({
  markdownTokenizer: {
    name: 'details',
    level: 'block',
    start: src => src.search(/^<details( open)?>$/m),
    tokenize(src, _tokens, lexer) {
      const head = OPEN.exec(src);
      if (!head) return undefined;
      const lines = src.slice(head[0].length).split('\n');
      const end = closingLine(lines, 0);
      if (end < 0) return undefined;
      const body = lines.slice(0, end).join('\n');
      const raw = head[0] + lines.slice(0, end + 1).join('\n') + (end + 1 < lines.length ? '\n' : '');
      return {
        type: 'details',
        raw,
        open: Boolean(head[1]),
        summary: unescapeHtml(head[2]),
        tokens: lexer.blockTokens(body.replace(/^\n+|\n+$/g, '')),
      };
    },
  },

  parseMarkdown: (token, helpers) => {
    const children = (helpers.parseBlockChildren ?? helpers.parseChildren)(token.tokens ?? []);
    return helpers.createNode('details', { open: token.open }, [
      helpers.createNode('detailsSummary', undefined, token.summary ? [helpers.createTextNode(token.summary)] : []),
      helpers.createNode('detailsContent', undefined, asBlocks(children)),
    ]);
  },

  renderMarkdown: (node, helpers) => {
    const [summary, content] = node.content ?? [];
    const title = (summary?.content ?? []).map((child: { text?: string }) => child.text ?? '').join('');
    const body = (content?.content ?? [])
      .map((child: JSONContent, index: number) => helpers.renderChild?.(child, index) ?? helpers.renderChildren([child]))
      .join('\n\n');
    return [`<details${node.attrs?.open ? ' open' : ''}>`, `<summary>${escapeHtml(title)}</summary>`, '', body, '', '</details>'].join('\n');
  },
});

/** The summary is exported as plain text, so it does not accept formatting that the export would drop. */
export const ToggleSummary = DetailsSummary.extend({ marks: '' });

export { DetailsContent as ToggleContent };
