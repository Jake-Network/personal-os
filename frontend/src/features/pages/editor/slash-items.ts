import { type Editor } from '@tiptap/core';

import { type BlockKind, convertCurrentBlock } from './block-transform';
import { insertSubpage, pickImages } from './image-upload';
import { type EditorBridge, type EditorCallbacks } from './types';

export type SlashContext = { editor: Editor; bridge: EditorBridge };

export interface SlashItem {
  id: string;
  group: string;
  label: string;
  description: string;
  icon: string;
  /** The markdown shortcut that makes the same block, shown at the right. */
  hint?: string;
  /** Other names that find the item: English, short forms, synonyms. */
  aliases: string[];
  /** Items that need a caller callback are hidden when the caller did not supply it. */
  needs?: keyof EditorCallbacks;
  run: (context: SlashContext) => void;
}

const turnInto =
  (kind: BlockKind) =>
  ({ editor }: SlashContext) =>
    convertCurrentBlock(editor, kind);

/** Opens the page-mention picker by typing its trigger, with a space before it when the cursor follows text. */
function startMention({ editor }: SlashContext) {
  const { $from } = editor.state.selection;
  const before = $from.parent.textBetween(Math.max(0, $from.parentOffset - 1), $from.parentOffset, undefined, '\ufffc');
  editor
    .chain()
    .focus()
    .insertContent(before && !/\s/.test(before) ? ' @' : '@')
    .run();
}

export const SLASH_ITEMS: SlashItem[] = [
  {
    id: 'paragraph',
    group: '기본 블록',
    label: '문단',
    description: '일반 텍스트로 쓰기',
    icon: 'T',
    aliases: ['text', 'paragraph', 'plain', '본문', '텍스트'],
    run: turnInto('paragraph'),
  },
  {
    id: 'heading1',
    group: '기본 블록',
    label: '제목 1',
    description: '큰 섹션 제목',
    icon: 'H1',
    hint: '#',
    aliases: ['h1', 'heading1', 'title', '제목1'],
    run: turnInto('heading1'),
  },
  {
    id: 'heading2',
    group: '기본 블록',
    label: '제목 2',
    description: '중간 섹션 제목',
    icon: 'H2',
    hint: '##',
    aliases: ['h2', 'heading2', 'subtitle', '제목2'],
    run: turnInto('heading2'),
  },
  {
    id: 'heading3',
    group: '기본 블록',
    label: '제목 3',
    description: '작은 섹션 제목',
    icon: 'H3',
    hint: '###',
    aliases: ['h3', 'heading3', '제목3'],
    run: turnInto('heading3'),
  },
  {
    id: 'bulletList',
    group: '기본 블록',
    label: '글머리 기호 목록',
    description: '순서 없는 목록',
    icon: '•',
    hint: '-',
    aliases: ['bullet', 'bulleted', 'list', 'ul', '글머리', '목록'],
    run: turnInto('bulletList'),
  },
  {
    id: 'orderedList',
    group: '기본 블록',
    label: '번호 매기기 목록',
    description: '번호가 붙는 목록',
    icon: '1.',
    hint: '1.',
    aliases: ['numbered', 'number', 'ordered', 'ol', '번호', '숫자'],
    run: turnInto('orderedList'),
  },
  {
    id: 'taskList',
    group: '기본 블록',
    label: '할 일 목록',
    description: '체크 상자로 할 일 관리',
    icon: '☑',
    hint: '[]',
    aliases: ['todo', 'to-do', 'task', 'check', 'checkbox', '할일', '체크'],
    run: turnInto('taskList'),
  },
  {
    id: 'toggle',
    group: '기본 블록',
    label: '토글 목록',
    description: '내용을 접고 펼치기',
    icon: '▸',
    aliases: ['toggle', 'details', 'collapse', '토글', '접기'],
    run: ({ editor }) => editor.chain().focus().setDetails().run(),
  },
  {
    id: 'blockquote',
    group: '기본 블록',
    label: '인용',
    description: '인용문 쓰기',
    icon: '❝',
    hint: '>',
    aliases: ['quote', 'blockquote', '인용문'],
    run: turnInto('blockquote'),
  },
  {
    id: 'divider',
    group: '기본 블록',
    label: '구분선',
    description: '블록 사이를 선으로 나누기',
    icon: '—',
    hint: '---',
    aliases: ['divider', 'hr', 'line', 'rule', '선', '가로줄'],
    run: ({ editor }) => editor.chain().focus().setHorizontalRule().run(),
  },
  {
    id: 'callout',
    group: '기본 블록',
    label: '콜아웃',
    description: '눈에 띄는 안내 상자',
    icon: '💡',
    aliases: ['callout', 'note', 'info', '알림', '안내'],
    run: turnInto('callout'),
  },
  {
    id: 'codeBlock',
    group: '고급 블록',
    label: '코드',
    description: '코드 블록',
    icon: '</>',
    hint: '```',
    aliases: ['code', 'codeblock', 'snippet', '코드블록'],
    run: turnInto('codeBlock'),
  },
  {
    id: 'table',
    group: '고급 블록',
    label: '표',
    description: '간단한 표 넣기',
    icon: '▦',
    aliases: ['table', 'grid', '테이블'],
    run: ({ editor }) => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    id: 'image',
    group: '미디어',
    label: '이미지',
    description: '파일을 올려 이미지 넣기',
    icon: '🖼',
    aliases: ['image', 'picture', 'photo', 'img', '사진', '그림'],
    needs: 'uploadImage',
    run: ({ editor, bridge }) => pickImages(editor, bridge),
  },
  {
    id: 'subpage',
    group: '페이지',
    label: '하위 페이지',
    description: '이 페이지 안에 새 페이지 만들기',
    icon: 'page',
    aliases: ['page', 'subpage', 'new page', '페이지', '새페이지'],
    needs: 'createSubpage',
    run: ({ editor, bridge }) => insertSubpage(editor, bridge),
  },
  {
    id: 'mention',
    group: '페이지',
    label: '페이지 링크',
    description: '다른 페이지를 언급하기',
    icon: '↗',
    hint: '@',
    aliases: ['mention', 'link to page', 'page link', '멘션', '언급', '링크'],
    needs: 'searchPages',
    run: startMention,
  },
];

const CHOSEONG = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const SYLLABLE_BASE = 0xac00;
const isSyllable = (char: string) => char >= '가' && char <= '힣';
const isJamo = (char: string) => char >= 'ㄱ' && char <= 'ㅎ';
const initialOf = (char: string) => (isSyllable(char) ? CHOSEONG[Math.floor((char.charCodeAt(0) - SYLLABLE_BASE) / 588)] : char);

/**
 * One character of the query against one of the target. The last query character may still be mid-composition: a lone
 * initial consonant (ㅈ for 제) or a syllable without its final consonant yet (모 for 목) also matches.
 */
function charMatches(target: string, query: string, last: boolean): boolean {
  if (target === query) return true;
  if (!last || !isSyllable(target)) return false;
  if (isJamo(query)) return initialOf(target) === query;
  if (!isSyllable(query)) return false;
  const queryCode = query.charCodeAt(0) - SYLLABLE_BASE;
  const targetCode = target.charCodeAt(0) - SYLLABLE_BASE;
  return queryCode % 28 === 0 && targetCode - (targetCode % 28) === queryCode;
}

/** -1 when `query` is not in `target`, otherwise where it starts. */
function findIn(target: string, query: string): number {
  for (let start = 0; start + query.length <= target.length; start += 1) {
    let ok = true;
    for (let i = 0; i < query.length && ok; i += 1) ok = charMatches(target[start + i], query[i], i === query.length - 1);
    if (ok) return start;
  }
  return -1;
}

const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, '');

/** 0: a name starts with the query, 1: a name contains it, 2: only the initial consonants match, null: no match. */
export function slashScore(item: Pick<SlashItem, 'label' | 'aliases'>, rawQuery: string): number | null {
  const query = normalize(rawQuery);
  if (!query) return 0;
  const names = [item.label, ...item.aliases].map(normalize);
  const found = names.map(name => findIn(name, query)).filter(index => index >= 0);
  if (found.length) return Math.min(...found) === 0 ? 0 : 1;
  if ([...query].every(isJamo) && names.some(name => [...name].map(initialOf).join('').includes(query))) return 2;
  return null;
}

/** The items to show for a query, best matches first; items whose callback the caller did not supply are left out. */
export function filterSlashItems(items: SlashItem[], query: string, callbacks: EditorCallbacks): SlashItem[] {
  return items
    .filter(item => !item.needs || Boolean(callbacks[item.needs]))
    .map((item, order) => ({ item, order, score: slashScore(item, query) }))
    .filter((entry): entry is { item: SlashItem; order: number; score: number } => entry.score !== null)
    .sort((a, b) => a.score - b.score || a.order - b.order)
    .map(entry => entry.item);
}
