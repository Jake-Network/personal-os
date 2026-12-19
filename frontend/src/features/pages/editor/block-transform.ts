import { type Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';

import { topLevelBlockAt } from './block-commands';

/** The block kinds "전환" (turn into) offers, in menu order. */
export const BLOCK_KINDS = [
  { kind: 'paragraph', label: '문단', icon: 'T' },
  { kind: 'heading1', label: '제목 1', icon: 'H1' },
  { kind: 'heading2', label: '제목 2', icon: 'H2' },
  { kind: 'heading3', label: '제목 3', icon: 'H3' },
  { kind: 'bulletList', label: '글머리 기호 목록', icon: '•' },
  { kind: 'orderedList', label: '번호 매기기 목록', icon: '1.' },
  { kind: 'taskList', label: '할 일 목록', icon: '☑' },
  { kind: 'blockquote', label: '인용', icon: '❝' },
  { kind: 'callout', label: '콜아웃', icon: '💡' },
  { kind: 'codeBlock', label: '코드', icon: '</>' },
] as const;

export type BlockKind = (typeof BLOCK_KINDS)[number]['kind'];

const LIST_KINDS = new Set<BlockKind>(['bulletList', 'orderedList', 'taskList']);

/** The type of the innermost list around the selection, if any. */
function innermostList(editor: Editor): string | null {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const name = $from.node(depth).type.name;
    if (LIST_KINDS.has(name as BlockKind)) return name;
  }
  return null;
}

/** Applies `kind` to the text blocks in the selection. Lists switch type in place; other kinds take the text out of the list first. */
function apply(editor: Editor, kind: BlockKind) {
  if (LIST_KINDS.has(kind)) {
    if (innermostList(editor) === kind) return;
    const chain = editor.chain().focus();
    if (kind === 'bulletList') chain.toggleBulletList().run();
    else if (kind === 'orderedList') chain.toggleOrderedList().run();
    else chain.toggleTaskList().run();
    return;
  }
  // Like Notion, a list item turned into a heading (or anything else that is not a list) leaves the list.
  for (let guard = 0; guard < 8 && innermostList(editor); guard += 1) {
    const item = editor.isActive('taskItem') ? 'taskItem' : 'listItem';
    if (!editor.commands.liftListItem(item)) break;
  }
  const chain = editor.chain().focus();
  if (kind === 'paragraph') chain.setParagraph().run();
  else if (kind === 'heading1' || kind === 'heading2' || kind === 'heading3') chain.setHeading({ level: Number(kind.slice(-1)) as 1 | 2 | 3 }).run();
  else if (kind === 'blockquote') {
    if (!editor.isActive('blockquote')) chain.setBlockquote().run();
  } else if (kind === 'callout') {
    if (!editor.isActive('callout')) chain.setCallout('note').run();
  } else chain.setCodeBlock().run();
}

/** Converts the block the cursor is in (the slash menu). */
export function convertCurrentBlock(editor: Editor, kind: BlockKind) {
  apply(editor, kind);
}

/** True when the top-level block can be turned into another kind (text, lists, quotes, callouts and code can). */
export function canConvertBlock(type: string): boolean {
  return ['paragraph', 'heading', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'callout', 'codeBlock'].includes(type);
}

/** Converts the whole top-level block at `pos` (the block menu). Wrappers are removed first, then `kind` is applied to all of its text. */
export function convertBlockAt(editor: Editor, pos: number, kind: BlockKind) {
  const block = topLevelBlockAt(editor.state.doc, pos);
  if (!block || !canConvertBlock(block.node.type.name)) return;
  const select = () => {
    const current = topLevelBlockAt(editor.state.doc, pos);
    if (!current) return;
    const { doc } = editor.state;
    const selection = TextSelection.between(doc.resolve(pos + 1), doc.resolve(pos + current.node.nodeSize - 1));
    editor.view.dispatch(editor.state.tr.setSelection(selection));
  };
  select();
  const sameList = LIST_KINDS.has(kind) && block.node.type.name === kind;
  if (sameList) return;
  const keepList = LIST_KINDS.has(kind) && LIST_KINDS.has(block.node.type.name as BlockKind);
  if (!keepList) {
    editor.commands.clearNodes();
    select();
  }
  apply(editor, kind);
}
