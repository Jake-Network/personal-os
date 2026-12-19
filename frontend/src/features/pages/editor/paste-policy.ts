import { Extension } from '@tiptap/core';
import { Fragment, type Node as PMNode, Slice } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { TableMap } from '@tiptap/pm/tables';

import { isAttachmentId } from './attachment-image';
import { isSafeHref } from './link-policy';

/*
 * Paste policy (D2). Markdown pasted as plain text stays text: the editor has no markdown paste handler. Pasted HTML is
 * parsed by the schema (external <img> never becomes an image node), then this filter removes what the schema alone
 * lets through: links with an unsafe scheme, images that do not refer to an attachment, and merged table cells, which
 * the simple-table format cannot store.
 */

/** Rebuilds a table without merged cells: each covered slot becomes an empty cell of the same kind. */
export function unmergeTable(table: PMNode): PMNode {
  let merged = false;
  table.forEach(row =>
    row.forEach(cell => {
      if ((cell.attrs.colspan ?? 1) > 1 || (cell.attrs.rowspan ?? 1) > 1) merged = true;
    }),
  );
  const map = TableMap.get(table);
  if (!merged && !map.problems?.length) return table;
  const rows: PMNode[] = [];
  for (let row = 0; row < map.height; row += 1) {
    const cells: PMNode[] = [];
    for (let col = 0; col < map.width; col += 1) {
      const pos = map.map[row * map.width + col];
      const cell = table.nodeAt(pos);
      if (!cell) continue;
      const rect = map.findCell(pos);
      if (rect.left === col && rect.top === row) {
        cells.push(cell.type.create({ ...cell.attrs, colspan: 1, rowspan: 1, colwidth: null }, cell.content, cell.marks));
      } else {
        const empty = cell.type.createAndFill();
        if (empty) cells.push(empty);
      }
    }
    const source = table.child(Math.min(row, table.childCount - 1));
    rows.push(source.type.create(source.attrs, cells));
  }
  return table.type.create(table.attrs, rows, table.marks);
}

function sanitizeNode(node: PMNode): PMNode | null {
  if (node.type.name === 'image' && !isAttachmentId(node.attrs.attachmentId)) return null;
  const marks = node.marks.filter(mark => mark.type.name !== 'link' || isSafeHref(mark.attrs.href));
  if (node.isText) return marks.length === node.marks.length ? node : node.mark(marks);
  const content = sanitizeFragment(node.content);
  // Dropping an image can empty a container that needs a child (a callout holding only that image): refill it.
  let next = node.type.validContent(content) ? node.type.create(node.attrs, content, marks) : node.type.createAndFill(node.attrs, content, marks);
  if (next && node.type.name === 'table') next = unmergeTable(next);
  return next;
}

export function sanitizeFragment(fragment: Fragment): Fragment {
  const nodes: PMNode[] = [];
  fragment.forEach(node => {
    const next = sanitizeNode(node);
    if (next) nodes.push(next);
  });
  return Fragment.from(nodes);
}

export function sanitizePastedSlice(slice: Slice): Slice {
  const content = sanitizeFragment(slice.content);
  return content.size ? new Slice(content, slice.openStart, slice.openEnd) : Slice.empty;
}

export const PastePolicy = Extension.create({
  name: 'pastePolicy',
  addProseMirrorPlugins() {
    return [new Plugin({ key: new PluginKey('pastePolicy'), props: { transformPasted: slice => sanitizePastedSlice(slice) } })];
  },
});
