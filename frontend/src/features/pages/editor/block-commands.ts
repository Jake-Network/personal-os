import { Fragment, type Node as PMNode, type ResolvedPos } from '@tiptap/pm/model';
import { type Command, type EditorState, NodeSelection, Selection, type Transaction } from '@tiptap/pm/state';

import { BLOCK_ID_TYPES } from './extensions';

/*
 * Block-level commands as plain ProseMirror commands, so they run (and are tested) without a browser. A "block" is
 * what the person sees as one row: a list item inside a list, otherwise the top-level node.
 */

const ITEM_TYPES = new Set(['listItem', 'taskItem']);

export type BlockRef = {
  /** Position just before the block. */
  pos: number;
  node: PMNode;
  /** The node that holds the block and its siblings, and where its content starts. */
  parent: PMNode;
  parentStart: number;
  index: number;
};

function blockAtDepth($pos: ResolvedPos, depth: number): BlockRef {
  return {
    pos: $pos.before(depth),
    node: $pos.node(depth),
    parent: $pos.node(depth - 1),
    parentStart: $pos.start(depth - 1),
    index: $pos.index(depth - 1),
  };
}

/** The block the selection is in: the innermost list item, or else the top-level block. */
export function currentBlock(state: EditorState): BlockRef | null {
  const { selection } = state;
  if (selection instanceof NodeSelection) {
    const { $from } = selection;
    if (ITEM_TYPES.has(selection.node.type.name) || $from.depth === 0) {
      return { pos: $from.pos, node: selection.node, parent: $from.parent, parentStart: $from.start(), index: $from.index() };
    }
  }
  const { $from } = selection;
  if ($from.depth === 0) return null;
  for (let depth = $from.depth; depth > 1; depth -= 1) {
    if (ITEM_TYPES.has($from.node(depth).type.name)) return blockAtDepth($from, depth);
  }
  return blockAtDepth($from, 1);
}

/** The top-level block that starts at `pos` (the drag handle and block menu work on these). */
export function topLevelBlockAt(doc: PMNode, pos: number): BlockRef | null {
  const node = doc.nodeAt(pos);
  if (!node || doc.resolve(pos).depth !== 0) return null;
  return { pos, node, parent: doc, parentStart: 0, index: doc.resolve(pos).index(0) };
}

/** Moves the selection by `delta` positions, keeping its kind (text, node or cell selection). */
function shiftSelection(tr: Transaction, selection: Selection, delta: number) {
  const json = selection.toJSON() as Record<string, unknown>;
  for (const key of ['anchor', 'head']) if (typeof json[key] === 'number') json[key] = (json[key] as number) + delta;
  try {
    tr.setSelection(Selection.fromJSON(tr.doc, json));
  } catch {
    tr.setSelection(Selection.near(tr.doc.resolve(Math.min(selection.from + delta, tr.doc.content.size))));
  }
}

/**
 * Swaps the current block with its neighbour above (-1) or below (1). The nodes themselves move, so every block keeps
 * its ID, and the selection moves with the block. At the edge of its parent the command does nothing.
 */
export function moveBlock(direction: -1 | 1): Command {
  return (state, dispatch) => {
    const block = currentBlock(state);
    if (!block) return false;
    const neighbourIndex = block.index + direction;
    if (neighbourIndex < 0 || neighbourIndex >= block.parent.childCount) return false;
    const neighbour = block.parent.child(neighbourIndex);
    if (dispatch) {
      const tr = state.tr;
      if (direction < 0) {
        const from = block.pos - neighbour.nodeSize;
        tr.replaceWith(from, block.pos + block.node.nodeSize, Fragment.from([block.node, neighbour]));
        shiftSelection(tr, state.selection, -neighbour.nodeSize);
      } else {
        const to = block.pos + block.node.nodeSize + neighbour.nodeSize;
        tr.replaceWith(block.pos, to, Fragment.from([neighbour, block.node]));
        shiftSelection(tr, state.selection, neighbour.nodeSize);
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

/** A copy without block IDs; the UniqueID extension gives the copy new ones in the same transaction. */
export function withoutIds(node: PMNode): PMNode {
  if (node.isText) return node;
  const content: PMNode[] = [];
  node.content.forEach(child => content.push(withoutIds(child)));
  const attrs = BLOCK_ID_TYPES.includes(node.type.name) && 'id' in node.attrs ? { ...node.attrs, id: null } : node.attrs;
  return node.type.create(attrs, Fragment.from(content), node.marks);
}

function duplicate(state: EditorState, block: BlockRef, moveSelection: boolean, dispatch?: (tr: Transaction) => void) {
  if (dispatch) {
    const at = block.pos + block.node.nodeSize;
    const tr = state.tr.insert(at, withoutIds(block.node));
    if (moveSelection) shiftSelection(tr, state.selection, block.node.nodeSize);
    else tr.setSelection(NodeSelection.create(tr.doc, at));
    dispatch(tr.scrollIntoView());
  }
  return true;
}

/** Inserts a copy of the current block below it and moves the selection into the copy. */
export const duplicateBlock: Command = (state, dispatch) => {
  const block = currentBlock(state);
  return block ? duplicate(state, block, true, dispatch) : false;
};

/** Inserts a copy of the top-level block at `pos` below it and selects the copy. */
export function duplicateBlockAt(pos: number): Command {
  return (state, dispatch) => {
    const block = topLevelBlockAt(state.doc, pos);
    return block ? duplicate(state, block, false, dispatch) : false;
  };
}

/** Deletes the top-level block at `pos`. Deleting the last block leaves one empty paragraph. */
export function deleteBlockAt(pos: number): Command {
  return (state, dispatch) => {
    const block = topLevelBlockAt(state.doc, pos);
    if (!block) return false;
    if (dispatch) {
      const tr = state.tr;
      if (state.doc.childCount === 1) tr.replaceWith(0, state.doc.content.size, state.schema.nodes.paragraph.create());
      else tr.delete(pos, pos + block.node.nodeSize);
      tr.setSelection(Selection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size))));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}
