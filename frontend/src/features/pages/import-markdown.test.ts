import { getSchema } from '@tiptap/core';
import { Node as PMNode } from '@tiptap/pm/model';
import { describe, expect, it } from 'vitest';

import { toMarkdown } from './editor';
import { schemaExtensions } from './editor/extensions';
import { markdownToPage } from './import-markdown';

const schema = getSchema(schemaExtensions);
const image = { type: 'image', attrs: { attachmentId: 7, alt: '사진' } };
const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

describe('마크다운 가져오기', () => {
  it('이미지만 담긴 토글·콜아웃·목록을 내보낸 파일도 저장할 수 있는 문서로 가져온다', () => {
    const exported = toMarkdown({
      type: 'doc',
      content: [
        { type: 'details', content: [{ type: 'detailsSummary', content: [{ type: 'text', text: '접힌 사진' }] }, { type: 'detailsContent', content: [image] }] },
        { type: 'callout', attrs: { kind: 'note' }, content: [image] },
        { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph('항목')] }] },
        paragraph('끝'),
      ],
    });
    const { content } = markdownToPage(exported, '노트.md');
    expect(() => PMNode.fromJSON(schema, content).check()).not.toThrow();
    const types = (content.content ?? []).map(block => block.type);
    expect(types).toContain('details');
    const details = content.content?.find(block => block.type === 'details');
    expect(details?.content?.[1]).toEqual({ type: 'detailsContent', content: [{ type: 'paragraph' }] });
  });
});
