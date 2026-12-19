import { type CareerRecordItem, type DecisionItem, type GoalItem, type JobApplicationItem, type TaskItem } from '@/api-client/model';
import { dateOnly } from '@/lib/utils/format';
import { compareKeys } from '@/lib/utils/zoned';

import { enumLabel } from '@/features/personal-data/consts/resources';

import { pageHref } from './api';
import { type IconName } from './editor/icons';

// Structured records a page can mention or link (design D4). The value shown is always read from the record API when
// rendered; the mention in the body keeps only {table, id, label}.

export const RECORD_TABLES = ['goals', 'tasks', 'career_records', 'job_applications', 'decision_journal'] as const;
export type RecordTable = (typeof RECORD_TABLES)[number];

export const isRecordTable = (table: string): table is RecordTable => (RECORD_TABLES as readonly string[]).includes(table);

export const RECORD_KIND: Record<RecordTable, { label: string; icon: IconName }> = {
  goals: { label: '목표', icon: 'target' },
  tasks: { label: '할 일', icon: 'task' },
  career_records: { label: '프로젝트', icon: 'flag' },
  job_applications: { label: '채용 지원', icon: 'briefcase' },
  decision_journal: { label: '결정', icon: 'scale' },
};

/** The fixed page property that links a record of this table (pages "about" the record), where there is one. */
export const PROPERTY_FIELD: Partial<Record<RecordTable, 'goal_id' | 'project_id' | 'application_id' | 'decision_id'>> = {
  goals: 'goal_id',
  career_records: 'project_id',
  job_applications: 'application_id',
  decision_journal: 'decision_id',
};

/** Where a mention opens. */
const RECORD_PATH: Record<string, (id: number) => string> = {
  pages: pageHref,
  goals: id => `/plan/goals?record=${id}`,
  tasks: id => `/plan/tasks?record=${id}`,
  job_applications: id => `/career?record=${id}`,
  career_records: id => `/career/records?record=${id}`,
  decision_journal: id => `/reflect?record=${id}`,
};

export const recordPath = (table: string, id: number): string | null => RECORD_PATH[table]?.(id) ?? null;

/** A record as a live card shows it: its current title and a one-line state. */
export interface LiveRecord {
  table: RecordTable;
  id: number;
  title: string;
  /** Current state in words (status, progress, due date). Null when there is nothing to say. */
  detail: string | null;
  /** Finished, dropped or otherwise no longer in play; listed after open records. */
  closed: boolean;
  /** Due or target date (date key), for records that have one. */
  due?: string | null;
}

export const recordKey = (table: string, id: number) => `${table}:${id}`;

const join = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ') || null;

/** Whole days from today to a date key; negative when it has passed. */
function days(target: string, today: string): number {
  return Math.round((Date.parse(`${target}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

export function dueLabel(due: string, today: string): string {
  const diff = days(due, today);
  if (diff === 0) return '오늘까지';
  if (diff === 1) return '내일까지';
  if (diff < 0) return `${-diff}일 지남`;
  if (diff < 7) return `D-${diff}`;
  return `${dateOnly(due)}까지`;
}

export function goalRecord(goal: GoalItem, today: string): LiveRecord {
  const status = goal.status ?? 'active';
  const unit = goal.unit ? ` ${goal.unit}` : '';
  // Progress is shown as recorded (free text); nothing is computed from it.
  const progress =
    goal.current_value && goal.target_value
      ? `${goal.current_value} / ${goal.target_value}${unit}`
      : goal.target_value
        ? `목표 ${goal.target_value}${unit}`
        : goal.current_value
          ? `현재 ${goal.current_value}${unit}`
          : null;
  return {
    table: 'goals',
    id: goal.id,
    title: goal.title,
    detail: join(enumLabel(status), progress, status === 'active' && goal.target_date && dueLabel(goal.target_date, today)),
    closed: status !== 'active',
    due: goal.target_date ?? null,
  };
}

export function taskRecord(task: TaskItem, today: string): LiveRecord {
  const status = task.status ?? 'todo';
  const open = status !== 'done';
  return {
    table: 'tasks',
    id: task.id,
    title: task.title,
    detail: join(enumLabel(status), open && task.due_on && dueLabel(task.due_on, today)),
    closed: !open,
    due: task.due_on ?? null,
  };
}

const CLOSED_APPLICATION = new Set(['rejected', 'withdrawn']);

export function applicationRecord(application: JobApplicationItem): LiveRecord {
  return {
    table: 'job_applications',
    id: application.id,
    title: join(application.company, application.role) ?? '채용 지원',
    detail: join(enumLabel(application.status), application.next_step && `다음: ${application.next_step}`),
    closed: CLOSED_APPLICATION.has(application.status),
  };
}

const PROGRESS_LABEL: Record<string, string> = { planned: '계획', active: '진행 중', completed: '완료', paused: '보류', cancelled: '취소' };

export function projectRecord(project: CareerRecordItem): LiveRecord {
  const progress = project.progress ?? null;
  return {
    table: 'career_records',
    id: project.id,
    title: project.title,
    detail: join(progress && (PROGRESS_LABEL[progress] ?? progress), project.status === 'draft' && '확인 전 초안'),
    closed: progress === 'completed' || progress === 'cancelled',
  };
}

export function decisionRecord(decision: DecisionItem, today: string): LiveRecord {
  let detail: string | null = null;
  if (decision.reviewed_at) detail = '결과를 돌아봄';
  else if (decision.review_on) detail = compareKeys(decision.review_on, today) <= 0 ? '돌아볼 때가 됨' : `${dateOnly(decision.review_on)}에 돌아보기`;
  return { table: 'decision_journal', id: decision.id, title: decision.title, detail, closed: !!decision.reviewed_at };
}

/** Records whose title contains the query (any case), open ones first, then the earliest match, then the title. */
export function searchRecords(records: LiveRecord[], query: string, limit = 12): LiveRecord[] {
  const needle = query.trim().toLowerCase();
  const scored = records
    .map(record => ({ record, at: needle ? record.title.toLowerCase().indexOf(needle) : 0 }))
    .filter(({ at }) => at >= 0);
  scored.sort(
    (a, b) => Number(a.record.closed) - Number(b.record.closed) || a.at - b.at || a.record.title.localeCompare(b.record.title, 'ko'),
  );
  return scored.slice(0, limit).map(({ record }) => record);
}
