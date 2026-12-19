import { getSchema } from '@tiptap/core';
import { Fragment, Node as PMNode, Slice } from '@tiptap/pm/model';
import { describe, expect, it } from 'vitest';

import { schemaExtensions } from './extensions';
import { sanitizePastedSlice, unmergeTable } from './paste-policy';

const schema = getSchema(schemaExtensions);
const node = (json: unknown) => PMNode.fromJSON(schema, json);
const slice = (...json: unknown[]) => new Slice(Fragment.from(json.map(node)), 0, 0);
const paragraph = (text: string, marks?: unknown[]) => ({ type: 'paragraph', content: [{ type: 'text', text, ...(marks ? { marks } : {}) }] });
const link = (href: string) => [{ type: 'link', attrs: { href } }];
const cell = (type: string, text: string, attrs: Record<string, unknown> = {}) => ({
  type,
  attrs,
  content: [text ? paragraph(text) : { type: 'paragraph' }],
});

describe('붙여넣기 정책', () => {
  it.each(['javascript:alert(1)', 'JAVASCRIPT:alert(1)', ' data:text/html,x', 'vbscript:msgbox', 'file:///etc/passwd'])(
    '%s 링크는 글자만 남긴다',
    href => {
      const cleaned = sanitizePastedSlice(slice(paragraph('누르기', link(href))));
      const text = cleaned.content.child(0).child(0);
      expect(text.text).toBe('누르기');
      expect(text.marks).toEqual([]);
    },
  );

  it.each(['https://a.b', 'mailto:me@a.b', '/notes/1', '#section'])('%s 링크는 그대로 둔다', href => {
    const cleaned = sanitizePastedSlice(slice(paragraph('링크', link(href))));
    expect(
      cleaned.content
        .child(0)
        .child(0)
        .marks.map(mark => mark.attrs.href),
    ).toEqual([href]);
  });

  it('첨부를 가리키지 않는 이미지는 버리고 첨부 이미지는 남긴다', () => {
    const cleaned = sanitizePastedSlice(
      slice(
        paragraph('앞'),
        { type: 'image', attrs: { attachmentId: null, alt: '외부' } },
        { type: 'image', attrs: { attachmentId: 5, alt: '첨부' } },
      ),
    );
    expect(cleaned.content.toJSON()).toEqual([paragraph('앞'), { type: 'image', attrs: { attachmentId: 5, alt: '첨부', title: null } }]);
  });

  it('다른 페이지의 첨부 이미지는 버린다 (저장이 거부되지 않게)', () => {
    const cleaned = sanitizePastedSlice(
      slice({ type: 'image', attrs: { attachmentId: 5 } }, { type: 'image', attrs: { attachmentId: 9 } }),
      id => id === 5,
    );
    expect(cleaned.content.toJSON()).toEqual([{ type: 'image', attrs: { attachmentId: 5, alt: null, title: null } }]);
  });

  it('이미지만 담긴 콜아웃은 빈 문단으로 채워 스키마를 지킨다', () => {
    const cleaned = sanitizePastedSlice(
      slice({ type: 'callout', attrs: { kind: 'note' }, content: [{ type: 'image', attrs: { attachmentId: null } }] }),
    );
    expect(() => cleaned.content.child(0).check()).not.toThrow();
    expect(cleaned.content.child(0).child(0).type.name).toBe('paragraph');
  });

  it('붙여넣은 HTML의 외부 <img>는 이미지 노드가 되지 않는다 (스키마 규칙)', () => {
    const rule = schema.nodes.image.spec.parseDOM?.[0];
    expect(rule?.tag).toBe('img[src]');
    const fake = (src: string) => ({ getAttribute: (name: string) => (name === 'src' ? src : null) }) as unknown as HTMLElement;
    const getAttrs = rule?.getAttrs as (element: HTMLElement) => unknown;
    expect(getAttrs(fake('https://example.com/a.png'))).toBe(false);
    expect(getAttrs(fake('data:image/png;base64,AAAA'))).toBe(false);
    expect(getAttrs(fake('/api/pages/attachments/5/content'))).not.toBe(false);
  });
});

describe('합친 칸이 있는 표', () => {
  it('가로로 합친 칸은 풀고 빈 칸을 채운다', () => {
    const table = node({
      type: 'table',
      content: [
        { type: 'tableRow', content: [cell('tableHeader', '합친', { colspan: 2 })] },
        { type: 'tableRow', content: [cell('tableCell', 'c'), cell('tableCell', 'd')] },
      ],
    });
    const plain = unmergeTable(table);
    expect(() => plain.check()).not.toThrow();
    expect(
      plain.toJSON().content.map((row: { content: { type: string; attrs: { colspan: number }; content: unknown[] }[] }) => row.content.length),
    ).toEqual([2, 2]);
    expect(plain.child(0).child(0).attrs.colspan).toBe(1);
    expect(plain.child(0).child(0).textContent).toBe('합친');
    expect(plain.child(0).child(1).type.name).toBe('tableHeader');
    expect(plain.child(0).child(1).textContent).toBe('');
  });

  it('세로로 합친 칸은 아래 행의 같은 열에 빈 칸을 넣는다', () => {
    const table = node({
      type: 'table',
      content: [
        { type: 'tableRow', content: [cell('tableCell', '세로', { rowspan: 2 }), cell('tableCell', 'b')] },
        { type: 'tableRow', content: [cell('tableCell', 'd')] },
      ],
    });
    const plain = unmergeTable(table);
    expect(plain.child(1).childCount).toBe(2);
    expect(plain.child(1).child(0).textContent).toBe('');
    expect(plain.child(1).child(1).textContent).toBe('d');
    expect(plain.child(0).child(0).attrs.rowspan).toBe(1);
  });

  it('합친 칸이 없는 표는 그대로 둔다', () => {
    const table = node({
      type: 'table',
      content: [
        { type: 'tableRow', content: [cell('tableHeader', 'h')] },
        { type: 'tableRow', content: [cell('tableCell', 'd')] },
      ],
    });
    expect(unmergeTable(table)).toBe(table);
  });

  it('붙여넣기 조각 안의 표도 정리한다', () => {
    const cleaned = sanitizePastedSlice(slice({ type: 'table', content: [{ type: 'tableRow', content: [cell('tableCell', 'a', { colspan: 3 })] }] }));
    expect(cleaned.content.child(0).child(0).childCount).toBe(3);
  });
});
