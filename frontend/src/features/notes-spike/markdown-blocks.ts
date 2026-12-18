import { type JSONContent } from '@tiptap/core';

const INLINE = new Set(['text', 'hardBreak', 'recordMention']);

/**
 * Inside a list item marked lexes loose text as an inline token, so a custom block's children can arrive as bare
 * text nodes. Group them into paragraphs, and never return an empty block list.
 */
export function asBlocks(children: JSONContent[]): JSONContent[] {
  const blocks: JSONContent[] = [];
  let run: JSONContent[] = [];
  const flush = () => {
    if (run.length) blocks.push({ type: 'paragraph', content: run });
    run = [];
  };
  for (const child of children) {
    if (INLINE.has(child.type ?? '')) run.push(child);
    else {
      flush();
      blocks.push(child);
    }
  }
  flush();
  return blocks.length ? blocks : [{ type: 'paragraph' }];
}
