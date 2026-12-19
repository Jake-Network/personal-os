import { describe, expect, it } from 'vitest';

import { contentSignature } from './content-signature';

const p = (text?: string, attrs?: Record<string, unknown>) => ({
  type: 'paragraph',
  ...(attrs ? { attrs } : {}),
  ...(text ? { content: [{ type: 'text', text }] } : {}),
});

describe('contentSignature', () => {
  it('ignores what loading in the editor adds', () => {
    const stored = { type: 'doc', content: [p('가'), { type: 'codeBlock', attrs: { language: null }, content: [{ type: 'text', text: 'x' }] }] };
    const loaded = {
      type: 'doc',
      content: [
        p('가', { id: 'a' }),
        { type: 'codeBlock', attrs: { id: 'b', language: null }, content: [{ type: 'text', text: 'x' }] },
        p(undefined, { id: 'c' }),
      ],
    };
    expect(contentSignature(loaded)).toBe(contentSignature(stored));
  });

  it('ignores link rendering defaults but not the address', () => {
    const link = (attrs: Record<string, unknown>) => ({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'l', marks: [{ type: 'link', attrs }] }] }],
    });
    expect(contentSignature(link({ href: 'https://a', target: '_blank', rel: 'noopener' }))).toBe(contentSignature(link({ href: 'https://a' })));
    expect(contentSignature(link({ href: 'https://b' }))).not.toBe(contentSignature(link({ href: 'https://a' })));
  });

  it('sees real edits, including an empty paragraph between blocks', () => {
    expect(contentSignature({ type: 'doc', content: [p('가')] })).not.toBe(contentSignature({ type: 'doc', content: [p('나')] }));
    expect(contentSignature({ type: 'doc', content: [p('가'), p(), p('나')] })).not.toBe(
      contentSignature({ type: 'doc', content: [p('가'), p('나')] }),
    );
  });

  it('keeps mention record IDs', () => {
    const mention = (id: number) => ({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'recordMention', attrs: { table: 'pages', id, label: 'x' } }] }],
    });
    expect(contentSignature(mention(1))).not.toBe(contentSignature(mention(2)));
  });
});
