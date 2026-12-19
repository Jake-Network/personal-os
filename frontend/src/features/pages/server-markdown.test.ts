import { describe, expect, it } from 'vitest';

import cases from '../../../../tests/fixtures/page_markdown/cases.json';
import { fromMarkdown, type JSONContent, toMarkdown, withoutBlockIds } from './editor';

/**
 * The server writes page markdown (app/modules/pages/markdown.py; fixture: scripts/page_markdown_fixture.py).
 * The editor must read that markdown back to the same document, and its own serializer must write the same text,
 * so an exported page imports without loss and the two serializers cannot drift apart.
 */
const fixture = cases as { name: string; doc: JSONContent; markdown: string }[];

/** Defaults the editor schema fills in (null attrs) are not part of the stored document. */
function normalise(node: JSONContent): JSONContent {
  const out: JSONContent = { type: node.type };
  if (node.text !== undefined) out.text = node.text;
  const attrs = Object.fromEntries(Object.entries(node.attrs ?? {}).filter(([, v]) => v !== null && v !== undefined));
  if (node.type === 'tableHeader' || node.type === 'tableCell') {
    for (const key of ['colspan', 'rowspan']) if (attrs[key] === 1) delete attrs[key];
  }
  if (node.type === 'orderedList' && attrs.start === 1) delete attrs.start;
  if (node.type === 'details' && attrs.open === false) delete attrs.open;
  if (Object.keys(attrs).length) out.attrs = attrs;
  if (node.marks?.length) {
    // Link rendering defaults (rel, target, class) are not stored: the server keeps only href and title.
    out.marks = node.marks.map(m => {
      const kept = Object.entries(m.attrs ?? {}).filter(([k, v]) => v !== null && (m.type !== 'link' || k === 'href' || k === 'title'));
      return kept.length ? { type: m.type, attrs: Object.fromEntries(kept) } : { type: m.type };
    });
  }
  if (node.content?.length) out.content = node.content.map(normalise);
  return out;
}

describe('server markdown fixture', () => {
  it.each(fixture.map(c => [c.name, c] as const))('%s reads back to the same document', (_name, c) => {
    expect(normalise(withoutBlockIds(fromMarkdown(c.markdown)))).toEqual(normalise(c.doc));
  });

  it.each(fixture.map(c => [c.name, c] as const))('%s is written the same by the editor', (_name, c) => {
    expect(toMarkdown(c.doc)).toBe(c.markdown);
  });
});
