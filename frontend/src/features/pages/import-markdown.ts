import { type JSONContent } from '@tiptap/core';

import { fromMarkdown } from './editor';

const FRONT_MATTER = /^---\n[\s\S]*?\n---\n/;

/** Containers that cannot exist empty: a list or table left without items goes; the rest get an empty paragraph. */
const DROP_WHEN_EMPTY = new Set(['bulletList', 'orderedList', 'taskList', 'table', 'tableRow']);
const FILL_WHEN_EMPTY = new Set(['blockquote', 'callout', 'detailsContent', 'tableCell', 'tableHeader']);
const NEEDS_PARAGRAPH_FIRST = new Set(['listItem', 'taskItem']);

/**
 * Images cannot travel with a markdown file (they are attachments of the page they were exported from). Removing one
 * can empty the container that held it (a toggle, a callout, a list item holding only an image), at any depth, so the
 * containers are refilled or dropped to keep the document loadable and saveable.
 */
function withoutImages(node: JSONContent): JSONContent | null {
  if (node.type === 'image') return null;
  if (!node.content) return node;
  const content = node.content.map(withoutImages).filter((n): n is JSONContent => n !== null);
  const type = node.type ?? '';
  if (!content.length && node.content.length) {
    if (DROP_WHEN_EMPTY.has(type)) return null;
    if (FILL_WHEN_EMPTY.has(type)) content.push({ type: 'paragraph' });
  }
  if (NEEDS_PARAGRAPH_FIRST.has(type) && content[0]?.type !== 'paragraph') content.unshift({ type: 'paragraph' });
  return { ...node, content };
}

/**
 * A markdown file as a new page: the first top-level `# heading` (or the file name) becomes the title.
 * Throws when the markdown holds something the page schema cannot place.
 */
export function markdownToPage(text: string, fileName: string): { title: string; content: JSONContent } {
  const source = text.replace(/\r\n?/g, '\n').replace(FRONT_MATTER, '');
  const parsed = withoutImages(fromMarkdown(source)) ?? { type: 'doc', content: [] };
  const blocks = parsed.content ?? [];
  const first = blocks[0];
  let title = fileName.replace(/\.(md|markdown|txt)$/i, '').trim();
  let rest = blocks;
  if (first?.type === 'heading' && first.attrs?.level === 1) {
    const heading = (first.content ?? [])
      .map(n => n.text ?? '')
      .join('')
      .trim();
    if (heading) {
      title = heading;
      rest = blocks.slice(1);
    }
  }
  // Empty containers (e.g. a list that only held an image) would not load: keep the document valid.
  const valid = rest.filter(
    b => !(['bulletList', 'orderedList', 'taskList', 'blockquote', 'callout', 'table'].includes(b.type ?? '') && !b.content?.length),
  );
  return { title: title.slice(0, 200), content: { type: 'doc', content: valid } };
}
