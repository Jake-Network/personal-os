import { getSchema, type JSONContent } from '@tiptap/core';
import { Node as PMNode } from '@tiptap/pm/model';
import { describe, expect, it } from 'vitest';

import { schemaExtensions } from './extensions';
import { fromMarkdown, toMarkdown, withoutBlockIds } from './markdown';
import { markdownUrl } from './markdown-fixes';

/*
 * D2 pass criteria (docs/notion-style-workspace-design.md): text, headings, lists, checkboxes, code, tables and links
 * must survive JSON -> markdown -> JSON unchanged; mentions, callouts and toggles round-trip in a fixed notation;
 * block IDs are not preserved. Everything that does change is pinned in "측정된 차이" so a library upgrade that
 * moves any of it fails here.
 */

type Child = JSONContent | string;
type Mark = string | { type: string; attrs?: Record<string, unknown> };

const schema = getSchema(schemaExtensions);
/** Fills schema defaults and rejects documents the editor could not hold. */
const norm = (json: JSONContent): JSONContent => {
  const node = PMNode.fromJSON(schema, json);
  node.check();
  return node.toJSON();
};
const roundTrip = (json: JSONContent) => fromMarkdown(toMarkdown(norm(json)));

const t = (text: string, ...marks: Mark[]): JSONContent => ({
  type: 'text',
  text,
  ...(marks.length ? { marks: marks.map(mark => (typeof mark === 'string' ? { type: mark } : mark)) } : {}),
});
const p = (...content: Child[]): JSONContent => ({
  type: 'paragraph',
  content: content.map(child => (typeof child === 'string' ? t(child) : child)),
});
const doc = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content });
const li = (...content: JSONContent[]): JSONContent => ({ type: 'listItem', content });
const ul = (...content: JSONContent[]): JSONContent => ({ type: 'bulletList', content });
const ol = (...content: JSONContent[]): JSONContent => ({ type: 'orderedList', content });
const cell = (type: string, attrs: Record<string, unknown>, ...content: JSONContent[]): JSONContent => ({ type, attrs, content });
const row = (...content: JSONContent[]): JSONContent => ({ type: 'tableRow', content });
const empty: JSONContent = { type: 'paragraph' };

const LOSSLESS: Record<string, JSONContent> = {
  literalHeading: doc(p('# 제목 아님')),
  literalBullet: doc(p('- 목록 아님')),
  literalOrdered: doc(p('1. 번호 아님')),
  literalQuote: doc(p('> 인용 아님')),
  literalTask: doc(p('[ ] 체크 아님')),
  literalFence: doc(p('```')),
  literalHr: doc(p('---')),
  literalDetails: doc(p('<details>')),
  literalCalloutInQuote: doc({ type: 'blockquote', content: [p('[!NOTE]'), p('본문')] }),
  literalHighlight: doc(p('a ==b== c')),
  literalMentionText: doc(p('[글](pos://goals/1)')),
  literalPipeInCell: doc({ type: 'table', content: [row(cell('tableHeader', {}, p('a|b'))), row(cell('tableCell', {}, p('c|d')))] }),
  codeWithBacktick: doc(p(t('a`b', 'code'))),
  codeBlockWithFence: doc({ type: 'codeBlock', attrs: { language: 'md' }, content: [t('```js\nx\n```')] }),
  codeBlockBlankEdges: doc({ type: 'codeBlock', attrs: { language: null }, content: [t('\n  들여쓰기\n\n끝\n')] }),
  emptyCodeBlock: doc({ type: 'codeBlock', attrs: { language: null } }),
  boldKoreanAdjacent: doc(p('한글', t('굵게', 'bold'), '조사')),
  boldPunctKorean: doc(p(t('"인용"', 'bold'), '이라고')),
  italicKoreanAdjacent: doc(p('한글', t('기울임', 'italic'), '조사')),
  strikeBold: doc(p(t('둘다', 'bold', 'strike'))),
  fourSpaces: doc(p('    네 칸 들여쓰기')),
  tabLead: doc(p('\t탭 시작')),
  setext: doc(p('가', { type: 'hardBreak' }, '---')),
  setextEq: doc(p('가', { type: 'hardBreak' }, '===')),
  literalPlus: doc(p('+ 더하기')),
  literalParenNum: doc(p('1) 번호')),
  literalDash: doc(p('-')),
  literalHashInList: doc(ul(li(p('# 해시')), li(p('- 대시')), li(p('1. 번호')))),
  eqCode: doc(p('if x==y and z==w')),
  boldBoth: doc(p('한글', t('"인용"', 'bold'), '조사')),
  boldDot: doc(p(t('굵게.', 'bold'), '다음')),
  italicParen: doc(p('한글', t('(기울임)', 'italic'), '은')),
  strikeParen: doc(p('한글', t('(취소)', 'strike'), '는')),
  highlightParen: doc(p('한글', t('(강조)', 'highlight'), '는')),
  boldItalicSame: doc(p(t('둘다', 'bold', 'italic'), ' 뒤')),
  italicInBold: doc(p(t('굵은 ', 'bold'), t('기울임', 'bold', 'italic'), t(' 끝', 'bold'))),
  boldInItalic: doc(p(t('기운 ', 'italic'), t('굵게', 'bold', 'italic'), t(' 끝', 'italic'))),
  boldStarText: doc(p(t('2*3', 'bold'), ' 과 ', t('a*', 'italic'))),
  twoBolds: doc(p(t('가', 'bold'), '와 ', t('나', 'bold'), ', 2 * 3 * 4')),
  tableInList: doc(ul(li(p('가'), { type: 'table', content: [row(cell('tableHeader', {}, p('h'))), row(cell('tableCell', {}, p('d')))] }, p('뒤')))),
  imageInList: doc(ul(li(p('가'), { type: 'image', attrs: { attachmentId: 3, alt: 'x', title: null } }))),
  headingInList: doc(ul(li(p('가'), { type: 'heading', attrs: { level: 2 }, content: [t('제목')] }, p('뒤')))),
  codeThenParaInList: doc(ul(li(p('가'), { type: 'codeBlock', attrs: { language: null }, content: [t('x')] }, p('뒤')))),
  hrTop: doc(p('가'), { type: 'horizontalRule' }, { type: 'horizontalRule' }, p('나')),
  emptyH1Only: doc({ type: 'heading', attrs: { level: 1 } }),
  strikeTilde: doc(p(t('a~b', 'strike'), ' ~~ ', t('끝', 'strike'))),
  linkInBold: doc(p(t('앞 ', 'bold'), t('링크', { type: 'link', attrs: { href: 'https://a.b' } }, 'bold'))),
  calloutInList: doc(ul(li(p('가'), { type: 'callout', attrs: { kind: 'note' }, content: [p('나')] }))),
  hrInList: doc(ul(li(p('가'), { type: 'horizontalRule' }, p('나')))),
  codeInTask: doc({
    type: 'taskList',
    content: [
      {
        type: 'taskItem',
        attrs: { checked: false },
        content: [p('가'), { type: 'codeBlock', attrs: { language: 'sh' }, content: [t('ls -la\n\necho')] }],
      },
    ],
  }),
  tableCellMarks: doc({
    type: 'table',
    content: [
      row(cell('tableHeader', {}, p(t('굵게', 'bold')))),
      row(cell('tableCell', {}, p(t('code|pipe', 'code'), ' ', t('링크', { type: 'link', attrs: { href: 'https://a.b' } })))),
    ],
  }),
  linkBold: doc(p(t('굵은 링크', { type: 'link', attrs: { href: 'https://a.b/c?d=1&e=2' } }, 'bold'))),
  linkParens: doc(p(t('괄호', { type: 'link', attrs: { href: 'https://a.b/c_(d)' } }))),
  multiSpaces: doc(p('가  나   다')),
  leadingSpaces: doc(p('   앞 공백')),
  trailingSpaces: doc(p('뒤 공백  ')),
  tabInText: doc(p('가\t나')),
  nbsp: doc(p('가\u00a0나')),
  twoEmptyParas: doc(p('가'), { type: 'paragraph' }, { type: 'paragraph' }, p('나')),
  leadingEmptyPara: doc({ type: 'paragraph' }, p('나')),
  trailingEmptyPara: doc(p('가'), { type: 'paragraph' }),
  onlyEmptyPara: doc({ type: 'paragraph' }),
  emptyHeading: doc({ type: 'heading', attrs: { level: 2 } }, p('가')),
  emptyQuote: doc({ type: 'blockquote', content: [{ type: 'paragraph' }] }),
  adjacentQuotes: doc({ type: 'blockquote', content: [p('가')] }, { type: 'blockquote', content: [p('나')] }),
  calloutThenQuote: doc({ type: 'callout', attrs: { kind: 'tip' }, content: [p('가')] }, { type: 'blockquote', content: [p('나')] }),
  quoteThenCallout: doc({ type: 'blockquote', content: [p('나')] }, { type: 'callout', attrs: { kind: 'tip' }, content: [p('가')] }),
  adjacentCallouts: doc(
    { type: 'callout', attrs: { kind: 'tip' }, content: [p('가')] },
    { type: 'callout', attrs: { kind: 'note' }, content: [p('나')] },
  ),
  listThenPara: doc(ul(li(p('가'))), p('나')),
  quoteInList: doc(ul(li(p('가'), { type: 'blockquote', content: [p('인용')] }))),
  listInQuote: doc({ type: 'blockquote', content: [ul(li(p('가'), ul(li(p('나')))))] }),
  taskWithBullets: doc({ type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [p('가'), ul(li(p('나')))] }] }),
  deepNesting: doc(ul(li(p('1'), ul(li(p('2'), ul(li(p('3'), ul(li(p('4'), ul(li(p('5')))))))))))),
  orderedInBullet10: doc({ type: 'orderedList', attrs: { start: 9 }, content: [li(p('아홉')), li(p('열'), ul(li(p('하위'))))] }),
  headingMarks: doc({ type: 'heading', attrs: { level: 3 }, content: [t('굵은', 'bold'), t(' 제목 '), t('code', 'code')] }),
  headingBreak: doc({ type: 'heading', attrs: { level: 1 }, content: [t('가'), { type: 'hardBreak' }, t('나')] }),
  toggleNested: doc({
    type: 'details',
    attrs: { open: true },
    content: [
      { type: 'detailsSummary', content: [t('바깥')] },
      {
        type: 'detailsContent',
        content: [
          p('가'),
          {
            type: 'details',
            attrs: { open: false },
            content: [
              { type: 'detailsSummary', content: [t('안')] },
              { type: 'detailsContent', content: [p('나')] },
            ],
          },
          { type: 'codeBlock', attrs: { language: null }, content: [t('</details>')] },
        ],
      },
    ],
  }),
  toggleEmptySummary: doc({
    type: 'details',
    attrs: { open: false },
    content: [{ type: 'detailsSummary' }, { type: 'detailsContent', content: [{ type: 'paragraph' }] }],
  }),
  toggleInList: doc(
    ul(
      li(p('가'), {
        type: 'details',
        attrs: { open: false },
        content: [
          { type: 'detailsSummary', content: [t('제목')] },
          { type: 'detailsContent', content: [p('나')] },
        ],
      }),
    ),
  ),
  toggleInCallout: doc({
    type: 'callout',
    attrs: { kind: 'note' },
    content: [
      {
        type: 'details',
        attrs: { open: false },
        content: [
          { type: 'detailsSummary', content: [t('제목')] },
          { type: 'detailsContent', content: [p('나')] },
        ],
      },
    ],
  }),
  calloutInToggle: doc({
    type: 'details',
    attrs: { open: false },
    content: [
      { type: 'detailsSummary', content: [t('제목')] },
      { type: 'detailsContent', content: [{ type: 'callout', attrs: { kind: 'warning' }, content: [p('나')] }] },
    ],
  }),
  calloutCode: doc({
    type: 'callout',
    attrs: { kind: 'note' },
    content: [{ type: 'codeBlock', attrs: { language: 'py' }, content: [t('a\n\n> b')] }],
  }),
  mentionBrackets: doc(p({ type: 'recordMention', attrs: { table: 'job_applications', id: 3, label: '[A사] 백엔드 (서울)' } })),
  mentionInHeading: doc({
    type: 'heading',
    attrs: { level: 2 },
    content: [{ type: 'recordMention', attrs: { table: 'goals', id: 1, label: '목표' } }],
  }),
  mentionInCell: doc({
    type: 'table',
    content: [
      row(cell('tableHeader', {}, p('h'))),
      row(cell('tableCell', {}, p({ type: 'recordMention', attrs: { table: 'accounts', id: 2, label: '계좌|A' } }))),
    ],
  }),
  imageBlock: doc({ type: 'image', attrs: { attachmentId: 7, alt: '대체 [글]', title: '제목 "따옴표"' } }),
  tableCellBreak: doc({
    type: 'table',
    content: [row(cell('tableHeader', {}, p('h'))), row(cell('tableCell', {}, p('가', { type: 'hardBreak' }, '나')))],
  }),
  tableEmptyCell: doc({
    type: 'table',
    content: [
      row(cell('tableHeader', {}, p('h')), cell('tableHeader', {}, { type: 'paragraph' })),
      row(cell('tableCell', {}, { type: 'paragraph' }), cell('tableCell', {}, p('d'))),
    ],
  }),
  tableInToggle: doc({
    type: 'details',
    attrs: { open: false },
    content: [
      { type: 'detailsSummary', content: [t('제목')] },
      { type: 'detailsContent', content: [{ type: 'table', content: [row(cell('tableHeader', {}, p('h'))), row(cell('tableCell', {}, p('d')))] }] },
    ],
  }),
  tableThenTable: doc(
    { type: 'table', content: [row(cell('tableHeader', {}, p('h'))), row(cell('tableCell', {}, p('d')))] },
    { type: 'table', content: [row(cell('tableHeader', {}, p('h2'))), row(cell('tableCell', {}, p('d2')))] },
  ),
  highlightBold: doc(p(t('강조', 'highlight', 'bold'), ' ', t('a=b', 'highlight'))),
  entityText: doc(p('&amp; 그대로, &lt; 그대로, <b>태그</b>')),
  backslashText: doc(p('C:\\Users\\이름 과 \\* 그리고 끝\\')),
  underscoreUrl: doc(p('snake_case_name 과 __init__ 그리고 2*3*4, ~물결~, ~~두물결')),
  emojiZwj: doc(p('👨‍👩‍👧 가족, 조합형 한글, 🇰🇷')),
  emptyListItemFirst: doc(ul(li(empty), li(p('가')))),
  emptyListItemLast: doc(ul(li(p('가')), li(empty))),
  emptyListItemWithNested: doc(ul(li(empty, ul(li(p('하위')))))),
  emptyTaskItem: doc({ type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [empty] }] }, p('뒤')),
  emptyParasBetweenBlocks: doc(
    { type: 'callout', attrs: { kind: 'note' }, content: [p('가')] },
    empty,
    empty,
    {
      type: 'details',
      attrs: { open: false },
      content: [
        { type: 'detailsSummary', content: [t('t')] },
        { type: 'detailsContent', content: [empty] },
      ],
    },
    empty,
  ),
  emptyParasThree: doc(p('가'), empty, empty, empty, p('나')),
  emptyParasLeadTrail: doc(empty, empty, p('가'), empty, empty),
  emptyParaInQuote: doc({ type: 'blockquote', content: [empty, p('가'), empty, p('나'), empty] }),
  emptyParaInToggle: doc({
    type: 'details',
    attrs: { open: false },
    content: [
      { type: 'detailsSummary', content: [t('t')] },
      { type: 'detailsContent', content: [empty, p('가'), empty] },
    ],
  }),
  emptyParaInListItem: doc(ul(li(p('가'), empty, p('나')))),
  emptyParaAroundRule: doc({ type: 'horizontalRule' }, empty, { type: 'horizontalRule' }),
  emptyParaAfterHeading: doc({ type: 'heading', attrs: { level: 1 }, content: [t('h')] }, empty, empty, p('가')),
  emptyParaBetweenLists: doc(ul(li(p('가'))), empty, ul(li(p('나')))),
  emptyParaAfterTable: doc({ type: 'table', content: [row(cell('tableHeader', {}, empty)), row(cell('tableCell', {}, empty))] }, empty, p('가')),
  hardBreakDouble: doc(p('가', { type: 'hardBreak' }, { type: 'hardBreak' }, '나')),
  hardBreakTriple: doc(p('가', { type: 'hardBreak' }, { type: 'hardBreak' }, { type: 'hardBreak' }, '나')),
  hardBreakTrailing: doc(p('가', { type: 'hardBreak' })),
  hardBreakLeading: doc(p({ type: 'hardBreak' }, '가')),
  hardBreakTrailingInList: doc(ul(li(p('가', { type: 'hardBreak' })), li(p('나')))),
  highlightEndsWithEquals: doc(p(t('a=', 'highlight'), ' 뒤')),
  highlightStartsWithEquals: doc(p(t('=a', 'highlight'))),
  equalsBeforeHighlight: doc(p('a=', t('b', 'highlight'), '=c')),
  boldEndsWithBackslash: doc(p(t('a\\', 'bold'), 'b')),
  italicEndsWithBackslash: doc(p(t('a\\', 'italic'), 'b')),
  strikeEndsWithBackslash: doc(p(t('a\\', 'strike'), 'b')),
  headingEndsWithHashes: doc({ type: 'heading', attrs: { level: 2 }, content: [t('제목 ##')] }),
  headingOnlyHash: doc({ type: 'heading', attrs: { level: 1 }, content: [t('#')] }),
  literalTableRows: doc(p('| a | b |', { type: 'hardBreak' }, '| --- | --- |')),
  linkTitleWithQuote: doc(p(t('글', { type: 'link', attrs: { href: 'https://a.b', title: '제목 "따옴표"' } }))),
  imageNoAlt: doc(p('앞'), { type: 'image', attrs: { attachmentId: 2147483647, alt: null, title: null } }, p('뒤')),
  toggleSummaryPlain: doc({
    type: 'details',
    attrs: { open: false },
    content: [
      { type: 'detailsSummary', content: [t('**별표** 제목')] },
      { type: 'detailsContent', content: [p('본문')] },
    ],
  }),
};

/** [why, input, what comes back]. None of these loses characters the user typed. */
const KNOWN_DIFFERENCES: [string, JSONContent, JSONContent][] = [
  ['빈 문단만 여러 개인 문서는 빈 문단 하나가 된다', doc(empty, empty), doc(empty)],
  ['공백만 있는 문단은 빈 문단이 된다', doc(p('가'), p('\u00a0'), p('나')), doc(p('가'), empty, p('나'))],
  ['줄바꿈만 있는 문단은 빈 문단이 된다', doc(p('가'), p({ type: 'hardBreak' }, { type: 'hardBreak' })), doc(p('가'), empty)],
  ['붙어 있는 같은 종류의 글머리 목록은 하나로 합쳐진다', doc(ul(li(p('가'))), ul(li(p('나')))), doc(ul(li(p('가')), li(p('나'))))],
  ['붙어 있는 번호 목록은 하나로 합쳐진다', doc(ol(li(p('가'))), ol(li(p('나')))), doc(ol(li(p('가')), li(p('나'))))],
  ['굵게 범위 양끝의 공백은 범위 밖으로 나간다', doc(p('가', t(' 굵게 ', 'bold'), '나')), doc(p('가 ', t('굵게', 'bold'), ' 나'))],
  [
    '줄바꿈에 걸린 서식은 줄바꿈에서 빠진다',
    doc(p(t('앞', 'bold'), { type: 'hardBreak', marks: [{ type: 'bold' }] }, t('뒤', 'bold'))),
    doc(p(t('앞', 'bold'), { type: 'hardBreak' }, t('뒤', 'bold'))),
  ],
  [
    '글자로 쓴 URL은 링크가 된다',
    doc(p('[글](https://a.b)')),
    doc(p('[글](', t('https://a.b', { type: 'link', attrs: { href: 'https://a.b' } }), ')')),
  ],
  [
    '머리행 없는 표는 빈 머리행이 생긴다',
    doc({ type: 'table', content: [row(cell('tableCell', {}, p('a'))), row(cell('tableCell', {}, p('c')))] }),
    doc({ type: 'table', content: [row(cell('tableHeader', {}, empty)), row(cell('tableCell', {}, p('a'))), row(cell('tableCell', {}, p('c')))] }),
  ],
  [
    '합친 칸은 풀린다',
    doc({
      type: 'table',
      content: [row(cell('tableHeader', { colspan: 2 }, p('합친'))), row(cell('tableCell', {}, p('c')), cell('tableCell', {}, p('d')))],
    }),
    doc({
      type: 'table',
      content: [
        row(cell('tableHeader', {}, p('합친')), cell('tableHeader', {}, empty)),
        row(cell('tableCell', {}, p('c')), cell('tableCell', {}, p('d'))),
      ],
    }),
  ],
  [
    '머리열은 일반 칸이 된다',
    doc({
      type: 'table',
      content: [
        row(cell('tableHeader', {}, p('h1')), cell('tableHeader', {}, p('h2'))),
        row(cell('tableHeader', {}, p('행머리')), cell('tableCell', {}, p('d'))),
      ],
    }),
    doc({
      type: 'table',
      content: [
        row(cell('tableHeader', {}, p('h1')), cell('tableHeader', {}, p('h2'))),
        row(cell('tableCell', {}, p('행머리')), cell('tableCell', {}, p('d'))),
      ],
    }),
  ],
];

/** Markdown the serializer must reproduce byte for byte: this is the notation other tools will read. */
const CANONICAL: Record<string, string> = {
  서식: '첫 문단입니다.\n\n둘째 문단, **굵게** *기울임* ~~취소~~ `코드` ==하이라이트== [링크](https://example.com)',
  제목: '# 제목 1\n\n## 제목 2\n\n### 제목 3',
  글머리: '- 하나\n- 둘\n  - 둘-1\n    - 둘-1-1\n- 셋',
  번호: '1. 하나\n2. 둘\n   1. 둘-1\n3. 셋',
  체크: '- [ ] 할 일\n- [x] 한 일\n  - [ ] 하위',
  코드: '```python\ndef f():\n    return "<a> & *b*"\n```',
  표: '| 이름  | 값                 |\n| --- | ----------------- |\n| 가   | **1**             |\n| 나   | [링크](https://a.b) |',
  링크: '[제목 있는 링크](https://example.com "타이틀")',
  인용: '> 인용\n>\n> 둘째 줄',
  구분선: '위\n\n---\n\n아래',
  콜아웃: '> [!WARNING]\n> 주의 문단\n>\n> - 목록',
  토글: '<details open>\n<summary>접힌 제목</summary>\n\n본문\n\n- 목록\n\n</details>',
  멘션: '오늘 [비상금 목표](pos://goals/12) 점검',
  이미지: '![대체](/api/pages/attachments/42/content "제목")',
  줄바꿈: '줄 하나  \n줄 둘',
};

describe('마크다운 왕복: 손실 없음', () => {
  it.each(Object.entries(LOSSLESS))('%s', (_name, input) => {
    expect(roundTrip(input)).toEqual(norm(input));
  });
});

describe('마크다운 왕복: 측정된 차이', () => {
  it.each(KNOWN_DIFFERENCES)('%s', (_why, input, expected) => {
    const output = roundTrip(input);
    expect(output).toEqual(norm(expected));
    expect(output).not.toEqual(norm(input));
  });

  it('표 칸에는 문단 하나만 들어간다 (스키마가 막는다)', () => {
    expect(() =>
      norm(doc({ type: 'table', content: [row(cell('tableHeader', {}, p('h'))), row(cell('tableCell', {}, p('가'), p('나')))] })),
    ).toThrow();
    expect(() =>
      norm(doc({ type: 'table', content: [row(cell('tableHeader', {}, p('h'))), row(cell('tableCell', {}, ul(li(p('가')))))] })),
    ).toThrow();
  });

  it('문장 안 이미지는 가져오지 못한다 (이미지는 블록이다)', () => {
    expect(() => fromMarkdown('문장 안 ![대체](/api/pages/attachments/5/content) 이미지')).toThrow();
  });
});

describe('마크다운 왕복: 주소와 참조', () => {
  const AWKWARD = ['https://a.b/c).png', 'https://a.b/c (1).png', 'https://a.b/<c>.png'];

  it.each(AWKWARD)('링크 주소 %s 는 문법을 깨지 않고 한 번 인코딩된 뒤 그대로 유지된다', href => {
    const once = roundTrip(doc(p(t('글', { type: 'link', attrs: { href } }))));
    expect(once.content![0].content).toEqual([
      expect.objectContaining({
        text: '글',
        marks: [expect.objectContaining({ type: 'link', attrs: expect.objectContaining({ href: markdownUrl(href) }) })],
      }),
    ]);
    expect(roundTrip(once)).toEqual(once);
  });

  it('참조 형식이 아닌 멘션은 라벨만 내보내고 링크를 만들지 않는다', () => {
    for (const attrs of [
      { table: 'x) [evil](https://evil.example', id: 1, label: '라벨' },
      { table: 'Goals2', id: 1, label: '라벨' },
      { table: 'goals', id: -1, label: '라벨' },
    ]) {
      const markdown = toMarkdown(norm(doc(p({ type: 'recordMention', attrs }))));
      expect(markdown).toBe('라벨');
      expect(JSON.stringify(fromMarkdown(markdown))).not.toContain('link');
    }
  });

  it('라벨이 빈 멘션은 테이블 이름을 라벨로 써서 참조를 잃지 않는다', () => {
    expect(roundTrip(doc(p({ type: 'recordMention', attrs: { table: 'goals', id: 1, label: '' } })))).toEqual(
      norm(doc(p({ type: 'recordMention', attrs: { table: 'goals', id: 1, label: 'goals' } }))),
    );
  });

  it('가져온 마크다운의 javascript:·data: 링크는 글자만 남긴다', () => {
    const imported = fromMarkdown('[누르기](javascript:alert(1)) 와 [자료](data:text/html,x) 와 [정상](https://a.b)');
    const linked = (imported.content![0].content ?? []).filter(node => node.marks?.some(mark => mark.type === 'link'));
    expect(linked.map(node => node.text)).toEqual(['정상']);
    expect(JSON.stringify(imported)).not.toMatch(/javascript:|data:text/);
    expect(JSON.stringify(imported)).toContain('누르기');
  });

  it('목록에 없는 콜아웃 종류는 note로 내보낸다', () => {
    expect(toMarkdown(doc({ type: 'callout', attrs: { kind: 'danger' }, content: [p('가')] }))).toBe('> [!NOTE]\n> 가');
  });

  it('토글 제목에는 서식을 넣을 수 없다 (내보내면 사라지므로 스키마가 막는다)', () => {
    expect(() =>
      norm(
        doc({
          type: 'details',
          attrs: { open: false },
          content: [
            { type: 'detailsSummary', content: [t('굵게', 'bold')] },
            { type: 'detailsContent', content: [p('본문')] },
          ],
        }),
      ),
    ).toThrow();
  });
});

describe('이미지 표기: 주소는 첨부 ID에서 만든다', () => {
  const image = (attachmentId: number, alt: string | null = null, title: string | null = null) => ({
    type: 'image',
    attrs: { attachmentId, alt, title },
  });

  it('첨부 주소 형식의 이미지는 attachmentId만 남기고 src는 저장하지 않는다', () => {
    const imported = fromMarkdown('![영수증](/api/pages/attachments/12/content "3월")');
    expect(imported).toEqual(norm(doc(image(12, '영수증', '3월'))));
    expect(JSON.stringify(imported)).not.toContain('src');
    expect(toMarkdown(imported)).toBe('![영수증](/api/pages/attachments/12/content "3월")');
  });

  it.each([
    'https://example.com/a.png',
    'data:image/png;base64,AAAA',
    'blob:http://127.0.0.1/x',
    '/api/pages/attachments/12/content?download=1',
    '/api/pages/attachments/12/content/../../secret',
    '/api/pages/attachments/abc/content',
    '/api/pages/attachments/0/content',
    '/api/pages/attachments/99999999999/content',
    'https://evil.example/api/pages/attachments/12/content',
  ])('다른 주소(%s)의 이미지는 버리고 대체 글은 문단으로 남긴다', src => {
    expect(fromMarkdown(`앞\n\n![설명](${src})\n\n뒤`)).toEqual(norm(doc(p('앞'), p('설명'), p('뒤'))));
  });

  it('대체 글이 없는 외부 이미지는 흔적 없이 사라진다', () => {
    expect(fromMarkdown('앞\n\n![](https://example.com/a.png)\n\n뒤')).toEqual(norm(doc(p('앞'), p('뒤'))));
    expect(fromMarkdown('![](https://example.com/a.png)')).toEqual(doc(empty));
  });

  it('문장 안 외부 이미지는 대체 글만 그 자리에 남는다', () => {
    expect(fromMarkdown('문장 ![그림](https://example.com/a.png) 끝')).toEqual(norm(doc(p('문장 그림 끝'))));
  });

  it('첨부 ID가 없는 이미지 노드는 대체 글만 내보낸다', () => {
    expect(toMarkdown(doc({ type: 'image', attrs: { attachmentId: null, alt: '설명', title: null } }))).toBe('설명');
  });

  it('스키마의 이미지 속성은 attachmentId·alt·title뿐이다', () => {
    expect(Object.keys(schema.nodes.image.spec.attrs ?? {}).sort()).toEqual(['alt', 'attachmentId', 'title']);
  });
});

describe('마크다운 표기', () => {
  it.each(Object.entries(CANONICAL))('%s', (_name, markdown) => {
    expect(toMarkdown(fromMarkdown(markdown))).toBe(markdown);
  });

  it('멘션은 pos:// 링크, 콜아웃은 GitHub 알림, 토글은 details로 쓴다', () => {
    const page = doc(
      p('목표 ', { type: 'recordMention', attrs: { table: 'goals', id: 12, label: '비상금' } }),
      { type: 'callout', attrs: { kind: 'tip' }, content: [p('팁')] },
      {
        type: 'details',
        attrs: { open: false },
        content: [
          { type: 'detailsSummary', content: [t('제목')] },
          { type: 'detailsContent', content: [p('본문')] },
        ],
      },
    );
    expect(toMarkdown(norm(page))).toBe(
      ['목표 [비상금](pos://goals/12)', '> [!TIP]\n> 팁', '<details>\n<summary>제목</summary>\n\n본문\n\n</details>'].join('\n\n'),
    );
  });

  it('빈 마크다운은 빈 문단 하나인 문서가 된다', () => {
    expect(fromMarkdown('')).toEqual(doc(empty));
  });
});

describe('블록 ID', () => {
  const withIds = doc(
    { type: 'heading', attrs: { id: 'b1', level: 2 }, content: [t('제목')] },
    { type: 'paragraph', attrs: { id: 'b2' }, content: [t('본문')] },
  );

  it('마크다운으로 나가지 않는다', () => {
    const markdown = toMarkdown(withIds);
    expect(markdown).toBe('## 제목\n\n본문');
    expect(JSON.stringify(fromMarkdown(markdown))).not.toContain('b1');
  });

  it('멘션의 레코드 id는 블록 ID가 아니므로 남긴다', () => {
    const page = doc({
      type: 'paragraph',
      attrs: { id: 'b1' },
      content: [{ type: 'recordMention', attrs: { table: 'goals', id: 12, label: '비상금' } }],
    });
    expect(withoutBlockIds(page)).toEqual(doc(p({ type: 'recordMention', attrs: { table: 'goals', id: 12, label: '비상금' } })));
  });

  it('ID를 뺀 문서는 왕복 뒤에도 같다', () => {
    expect(fromMarkdown(toMarkdown(withIds))).toEqual(norm(withoutBlockIds(withIds)));
  });
});
