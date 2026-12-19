import { type JSONContent } from '@tiptap/core';

const LINK_KEYS = new Set(['href', 'title']);

function normalise(node: JSONContent): JSONContent {
  const out: JSONContent = { type: node.type };
  if (node.text !== undefined) out.text = node.text;
  const attrs = Object.entries(node.attrs ?? {}).filter(
    ([key, value]) => value !== null && value !== undefined && !(key === 'id' && node.type !== 'recordMention'),
  );
  if (attrs.length) out.attrs = Object.fromEntries(attrs.sort(([a], [b]) => a.localeCompare(b)));
  if (node.marks?.length) {
    out.marks = node.marks.map(mark => {
      const kept = Object.entries(mark.attrs ?? {}).filter(([k, v]) => v !== null && v !== undefined && (mark.type !== 'link' || LINK_KEYS.has(k)));
      return kept.length ? { type: mark.type, attrs: Object.fromEntries(kept) } : { type: mark.type };
    });
  }
  if (node.content?.length) out.content = node.content.map(normalise);
  return out;
}

/**
 * What the server would store for this body, as a comparable string: block IDs, empty attributes, link rendering
 * defaults and trailing empty paragraphs (the editor adds one after a final non-paragraph block) are ignored.
 * Two documents with the same signature need no save.
 */
export function contentSignature(doc: JSONContent | null | undefined): string {
  const blocks = [...((doc?.content ?? []) as JSONContent[])];
  while (blocks.length && blocks[blocks.length - 1].type === 'paragraph' && !blocks[blocks.length - 1].content?.length) blocks.pop();
  return JSON.stringify(normalise({ type: 'doc', content: blocks }));
}
