import { getSchema, type JSONContent } from '@tiptap/core';
import { MarkdownManager } from '@tiptap/markdown';
import { Fragment, type Node as PMNode, type Schema } from '@tiptap/pm/model';

import { DROPPED_IMAGE } from './attachment-image';
import { BLOCK_ID_TYPES, schemaExtensions } from './extensions';
import { isSafeHref } from './link-policy';
import { asBlocks } from './markdown-blocks';

let cached: { manager: MarkdownManager; schema: Schema } | undefined;

function setup() {
  if (cached) return cached;
  const manager = new MarkdownManager({ extensions: schemaExtensions });
  // The text escaper is not an extension point. Literal `==` would otherwise come back as a highlight, and a `=` at
  // the edge of a text node would join the `==` of a highlight that starts or ends there.
  const internals = manager as unknown as { escapeMarkdownSyntax: (text: string) => string };
  const escape = internals.escapeMarkdownSyntax.bind(manager);
  internals.escapeMarkdownSyntax = text =>
    escape(text)
      .replace(/==/g, '\\=\\=')
      .replace(/^=|(?<!\\)=$/g, '\\=');
  cached = { manager, schema: getSchema(schemaExtensions) };
  return cached;
}

/** The empty-paragraph marker, where the parser returned it as text instead of an empty paragraph. */
const isEmptyMarker = (node: JSONContent) =>
  node.type === 'paragraph' && node.content?.length === 1 && node.content[0].type === 'text' && /^(&nbsp;|\u00a0)$/.test(node.content[0].text ?? '');

/** Parsed markdown can leave a container without its required child (an empty quote, an empty document). Fill those. */
function fill(schema: Schema, node: JSONContent): PMNode {
  if (node.type === 'text') {
    const marks = node.marks?.filter(mark => mark.type !== 'link' || isSafeHref(mark.attrs?.href));
    return schema.nodeFromJSON({ ...node, marks });
  }
  if (isEmptyMarker(node)) return schema.nodes.paragraph.create(node.attrs);
  const type = schema.nodes[node.type ?? ''];
  if (!type) throw new Error(`알 수 없는 블록: ${node.type}`);
  // An image the importer dropped leaves its alt text, or nothing; at block level that text needs a paragraph.
  const kept = (node.content ?? []).filter(child => child.type !== 'text' || (child.text && child.text !== DROPPED_IMAGE));
  const blocks = type.inlineContent || !kept.some(child => child.type === 'text') ? kept : asBlocks(kept);
  const children = Fragment.fromArray(blocks.map(child => fill(schema, child)));
  const marks = (node.marks ?? []).map(mark => schema.markFromJSON(mark));
  const filled = type.createAndFill(node.attrs, children, marks);
  if (!filled) throw new Error(`${node.type} 블록에 들어갈 수 없는 내용이 있습니다.`);
  return filled;
}

export function toMarkdown(doc: JSONContent): string {
  return setup().manager.serialize(doc);
}

/** Returns a document that is valid for the page schema, or throws when the markdown holds something the schema cannot place. */
export function fromMarkdown(text: string): JSONContent {
  const { manager, schema } = setup();
  const doc = fill(schema, manager.parse(text));
  doc.check();
  return doc.toJSON();
}

/**
 * Block IDs are not part of the markdown contract; drop them (and attrs left empty) before comparing documents.
 * Only block nodes are touched: a record mention also has an `id` attribute, and that one is the record's.
 */
export function withoutBlockIds(node: JSONContent): JSONContent {
  const next: JSONContent = { ...node };
  if (node.attrs && BLOCK_ID_TYPES.includes(node.type ?? '')) {
    const attrs = Object.fromEntries(Object.entries(node.attrs).filter(([key]) => key !== 'id'));
    if (Object.keys(attrs).length) next.attrs = attrs;
    else delete next.attrs;
  }
  if (node.content) next.content = node.content.map(withoutBlockIds);
  return next;
}
