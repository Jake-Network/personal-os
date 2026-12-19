import { type JSONContent } from '@tiptap/core';

import { type PageCreateKind } from '@/api-client/model';
import { addDays, compareKeys } from '@/lib/utils/zoned';

import { type LiveRecord, type RecordTable } from './record-links';

/** What a template with live sections is filled from when the page is created. */
export interface TemplateContext {
  records: LiveRecord[];
  today: string;
  /** Tables that could not be read: the template says so instead of an empty list. */
  failed: RecordTable[];
}

export interface PageTemplate {
  id: string;
  label: string;
  description: string;
  /** An emoji shown in the gallery and set as the page icon. */
  icon: string;
  kind: PageCreateKind;
  title?: string;
  status?: 'active' | 'on_hold' | 'done' | null;
  /** Record lists the template lists as live mentions; read once when the page is created. */
  liveRecords?: RecordTable[];
  content: (context?: TemplateContext) => JSONContent;
}

const text = (value: string): JSONContent => ({ type: 'text', text: value });
export const p = (...inline: (string | JSONContent)[]): JSONContent => ({
  type: 'paragraph',
  ...(inline.length ? { content: inline.map(i => (typeof i === 'string' ? text(i) : i)) } : {}),
});
export const h = (level: 1 | 2 | 3, value: string): JSONContent => ({ type: 'heading', attrs: { level }, content: [text(value)] });
export const todo = (...items: string[]): JSONContent => ({
  type: 'taskList',
  content: items.map(item => ({ type: 'taskItem', attrs: { checked: false }, content: [p(...(item ? [item] : []))] })),
});
export const bullets = (...items: string[]): JSONContent => ({
  type: 'bulletList',
  content: items.map(item => ({ type: 'listItem', content: [p(...(item ? [item] : []))] })),
});
export const callout = (kind: 'note' | 'tip' | 'warning', value: string): JSONContent => ({
  type: 'callout',
  attrs: { kind },
  content: [p(value)],
});
export const numbered = (...items: string[]): JSONContent => ({
  type: 'orderedList',
  content: items.map(item => ({ type: 'listItem', content: [p(...(item ? [item] : []))] })),
});
export const quote = (value = ''): JSONContent => ({ type: 'blockquote', content: [p(...(value ? [value] : []))] });
/** A collapsible toggle with a summary line and an empty body. */
export const toggle = (summary: string, ...body: JSONContent[]): JSONContent => ({
  type: 'details',
  content: [
    { type: 'detailsSummary', content: [text(summary)] },
    { type: 'detailsContent', content: body.length ? body : [p()] },
  ],
});
/** A key-value table: one row per label, the value cell left empty. */
export const fieldTable = (...labels: string[]): JSONContent => ({
  type: 'table',
  content: labels.map(label => ({
    type: 'tableRow',
    content: [
      { type: 'tableHeader', content: [p(label)] },
      { type: 'tableCell', content: [p()] },
    ],
  })),
});
export const doc = (...blocks: JSONContent[]): JSONContent => ({ type: 'doc', content: blocks });

/** A live mention of a record: the editor shows its current title and state, the body keeps only the reference. */
export const mention = (record: Pick<LiveRecord, 'table' | 'id' | 'title'>): JSONContent => ({
  type: 'recordMention',
  attrs: { table: record.table, id: record.id, label: record.title },
});

/**
 * One bullet per record, or a note saying there were none or that they could not be read. Never an empty list that
 * would look like "nothing in progress" when the records were simply not loaded.
 */
export function liveList(records: LiveRecord[], failed: boolean, empty: string, what: string): JSONContent[] {
  if (failed) return [callout('warning', `${what}을(를) 불러오지 못해 목록을 넣지 못했습니다. @를 입력해 직접 연결하세요.`)];
  if (!records.length) return [callout('note', empty)];
  return [{ type: 'bulletList', content: records.map(record => ({ type: 'listItem', content: [p(mention(record), ' ')] })) }];
}

/** Open goals and projects, for the weekly review. */
export function inProgress(context: TemplateContext): LiveRecord[] {
  return context.records.filter(r => (r.table === 'goals' || r.table === 'career_records') && !r.closed);
}

/** Open tasks due by tomorrow (overdue first), for the daily plan. */
export function dueSoon(context: TemplateContext): LiveRecord[] {
  const limit = addDays(context.today, 1);
  return context.records
    .filter(r => r.table === 'tasks' && !r.closed && r.due && compareKeys(r.due, limit) <= 0)
    .sort((a, b) => compareKeys(a.due!, b.due!) || a.title.localeCompare(b.title, 'ko'));
}

export const BLANK_TEMPLATE: PageTemplate = {
  id: 'blank',
  label: '빈 페이지',
  description: '아무것도 없는 페이지에서 시작합니다.',
  icon: '📄',
  kind: 'note',
  content: () => doc(),
};

/** Built-in templates. The weekly review and daily plan start with live mentions of the records in play that day. */
export const PAGE_TEMPLATES: PageTemplate[] = [
  BLANK_TEMPLATE,
  {
    id: 'meeting',
    label: '회의록',
    description: '참석자, 안건, 결정, 후속 할 일',
    icon: '🗓️',
    kind: 'meeting',
    title: '회의록',
    content: () => doc(h(2, '참석자'), bullets(''), h(2, '안건'), bullets(''), h(2, '결정'), bullets(''), h(2, '후속 할 일'), todo('')),
  },
  {
    id: 'project-log',
    label: '프로젝트 로그',
    description: '목표, 진행 상황, 막힌 점, 다음 단계',
    icon: '🚧',
    kind: 'project_log',
    title: '프로젝트 로그',
    status: 'active',
    content: () =>
      doc(
        callout('tip', '이 프로젝트가 끝났다고 말할 수 있는 기준을 적어 두세요.'),
        h(2, '목표'),
        p(),
        h(2, '진행 상황'),
        bullets(''),
        h(2, '막힌 점'),
        bullets(''),
        h(2, '다음 단계'),
        todo(''),
      ),
  },
  {
    id: 'weekly-review',
    label: '주간 회고',
    description: '진행 중인 목표·프로젝트를 보며 잘된 것, 아쉬운 것, 다음 주에 할 것',
    icon: '🔁',
    kind: 'review',
    title: '주간 회고',
    liveRecords: ['goals', 'career_records'],
    content: context =>
      doc(
        ...(context
          ? [
              h(2, '진행 중인 목표와 프로젝트'),
              ...liveList(
                inProgress(context),
                context.failed.includes('goals') || context.failed.includes('career_records'),
                '진행 중인 목표나 프로젝트가 없습니다. @를 입력해 연결할 수 있습니다.',
                '목표·프로젝트',
              ),
            ]
          : []),
        h(2, '이번 주 잘된 것'),
        bullets(''),
        h(2, '아쉬운 것'),
        bullets(''),
        h(2, '배운 것'),
        p(),
        h(2, '다음 주에 할 것'),
        todo(''),
      ),
  },
  {
    id: 'decision',
    label: '결정 문서',
    description: '배경, 선택지, 판단 기준, 결정과 이유',
    icon: '⚖️',
    kind: 'note',
    title: '결정 문서',
    content: () =>
      doc(
        h(2, '배경'),
        p(),
        h(2, '선택지'),
        bullets('선택지 A', '선택지 B'),
        h(2, '판단 기준'),
        bullets(''),
        h(2, '결정과 이유'),
        p(),
        callout('note', '나중에 결과를 돌아볼 날짜를 정해 두세요.'),
      ),
  },
  {
    id: 'daily-plan',
    label: '일일 계획',
    description: '마감이 다가온 할 일, 오늘의 우선순위, 하루 마무리',
    icon: '☀️',
    kind: 'note',
    title: '일일 계획',
    liveRecords: ['tasks'],
    content: context =>
      doc(
        ...(context
          ? [h(2, '마감이 다가온 할 일'), ...liveList(dueSoon(context), context.failed.includes('tasks'), '내일까지 마감인 할 일이 없습니다.', '할 일')]
          : []),
        h(2, '오늘의 우선순위'),
        numbered('', '', ''),
        h(2, '할 일'),
        todo('', ''),
        h(2, '시간 계획'),
        bullets('오전', '오후', '저녁'),
        toggle('하루 마무리', p('잘된 것:'), p('내일로 넘길 것:')),
      ),
  },
  {
    id: 'reading-note',
    label: '독서 노트',
    description: '책 정보, 인상 깊은 문장, 생각, 적용할 것',
    icon: '📚',
    kind: 'note',
    title: '독서 노트',
    content: () =>
      doc(
        fieldTable('저자', '읽은 기간', '한 줄 평'),
        h(2, '인상 깊은 문장'),
        quote(),
        h(2, '생각과 질문'),
        bullets(''),
        h(2, '적용할 것'),
        todo(''),
      ),
  },
];
