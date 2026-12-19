import { type Extensions, type JSONContent } from '@tiptap/core';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableRow } from '@tiptap/extension-table';
import { generateUniqueIds, UniqueID } from '@tiptap/extension-unique-id';
import { StarterKit } from '@tiptap/starter-kit';

import { PageImage } from './attachment-image';
import { Callout } from './callout';
import { isSafeHref } from './link-policy';
import {
  PageBold,
  PageCodeBlock,
  PageHardBreak,
  PageHeading,
  PageHighlight,
  PageHorizontalRule,
  PageItalic,
  PageLink,
  PageParagraph,
  PageStrike,
  PageTable,
  PageTableCell,
  PageTableHeader,
} from './markdown-fixes';
import { RecordMention } from './record-mention';
import { Toggle, ToggleContent, ToggleSummary } from './toggle';

/** Nodes that carry a stable `attrs.id`. Table rows/cells and the toggle's inner parts are addressed through their parent. */
export const BLOCK_ID_TYPES = [
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'taskList',
  'listItem',
  'taskItem',
  'blockquote',
  'codeBlock',
  'horizontalRule',
  'callout',
  'details',
  'table',
  'image',
];

/** The page schema. The editor and the markdown round-trip test share this list so they cannot drift. */
export const schemaExtensions: Extensions = [
  StarterKit.configure({
    // Underline has no standard markdown form and is not in the block set.
    underline: false,
    // Replaced below by variants that fix markdown round-trip losses.
    paragraph: false,
    codeBlock: false,
    hardBreak: false,
    bold: false,
    italic: false,
    strike: false,
    link: false,
    heading: false,
    horizontalRule: false,
  }),
  PageParagraph,
  PageHeading.configure({ levels: [1, 2, 3] }),
  PageHorizontalRule,
  PageStrike,
  PageCodeBlock,
  PageHardBreak,
  PageBold,
  PageItalic,
  // Pasted HTML, autolinks and setLink all pass through this check, so the editor never holds a link the importer would drop.
  PageLink.configure({ openOnClick: false, isAllowedUri: url => isSafeHref(url) }),
  PageHighlight,
  TaskList,
  TaskItem.configure({ nested: true }),
  PageTable.configure({ resizable: false }),
  TableRow,
  PageTableHeader,
  PageTableCell,
  Toggle.configure({ persist: true }),
  ToggleSummary,
  ToggleContent,
  PageImage,
  Callout,
  RecordMention,
];

export const editorExtensions: Extensions = [...schemaExtensions, UniqueID.configure({ types: BLOCK_ID_TYPES })];

/**
 * Gives every block an ID before the document enters the editor, so loading content never depends on a follow-up
 * ID transaction. Documents from the server already carry IDs; imported markdown and templates go through this.
 */
export const withBlockIds = (doc: JSONContent): JSONContent => generateUniqueIds(doc, editorExtensions);
