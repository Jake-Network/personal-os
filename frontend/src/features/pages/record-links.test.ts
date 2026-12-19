import { describe, expect, it } from 'vitest';

import { type CareerRecordItem, type DecisionItem, type GoalItem, type JobApplicationItem, type TaskItem } from '@/api-client/model';

import {
  applicationRecord,
  decisionRecord,
  dueLabel,
  goalRecord,
  isRecordTable,
  projectRecord,
  recordPath,
  searchRecords,
  taskRecord,
} from './record-links';

const TODAY = '2026-12-19';

describe('live record cards', () => {
  it('shows a goal as recorded, with the days left only while it is active', () => {
    const goal: GoalItem = { id: 3, title: '마라톤 완주', category: 'health', status: 'active', current_value: '21', target_value: '42', unit: 'km', target_date: '2026-12-24' };
    expect(goalRecord(goal, TODAY)).toEqual({ table: 'goals', id: 3, title: '마라톤 완주', detail: '진행 중 · 21 / 42 km · D-5', closed: false, due: '2026-12-24' });
    expect(goalRecord({ ...goal, status: 'done' }, TODAY)).toMatchObject({ detail: '완료 · 21 / 42 km', closed: true });
  });

  it('does not invent progress for a goal without values', () => {
    expect(goalRecord({ id: 1, title: '독서', category: 'personal' }, TODAY).detail).toBe('진행 중');
  });

  it('says when a task is overdue and drops the due date once it is done', () => {
    const task: TaskItem = { id: 7, title: '이력서 수정', status: 'doing', due_on: '2026-12-17' };
    expect(taskRecord(task, TODAY)).toMatchObject({ detail: '진행 중 · 2일 지남', closed: false });
    expect(taskRecord({ ...task, status: 'done' }, TODAY)).toMatchObject({ detail: '완료', closed: true });
    expect(taskRecord({ id: 8, title: '장보기' }, TODAY).detail).toBe('할 일');
  });

  it('labels due dates relative to today', () => {
    expect(dueLabel(TODAY, TODAY)).toBe('오늘까지');
    expect(dueLabel('2026-12-20', TODAY)).toBe('내일까지');
    expect(dueLabel('2026-12-23', TODAY)).toBe('D-4');
    expect(dueLabel('2027-01-30', TODAY)).toMatch(/까지$/);
  });

  it('names an application by company and role and marks finished ones closed', () => {
    const application: JobApplicationItem = { id: 2, company: '가나다', role: '백엔드', status: 'interviewing', next_step: '2차 면접' };
    expect(applicationRecord(application)).toMatchObject({ title: '가나다 · 백엔드', detail: '면접 중 · 다음: 2차 면접', closed: false });
    expect(applicationRecord({ ...application, status: 'rejected', next_step: null }).closed).toBe(true);
  });

  it('flags an unconfirmed project draft', () => {
    const project = { id: 4, kind: 'project', title: '검색 개선', progress: 'active', status: 'draft' } as CareerRecordItem;
    expect(projectRecord(project)).toMatchObject({ detail: '진행 중 · 확인 전 초안', closed: false });
    expect(projectRecord({ ...project, progress: 'completed', status: 'confirmed' } as CareerRecordItem).closed).toBe(true);
  });

  it('tells whether a decision is due for review', () => {
    const decision = { id: 5, title: '이직', review_on: '2026-12-01', reviewed_at: null } as DecisionItem;
    expect(decisionRecord(decision, TODAY).detail).toBe('돌아볼 때가 됨');
    expect(decisionRecord({ ...decision, reviewed_at: '2026-12-02T00:00:00Z' }, TODAY)).toMatchObject({ detail: '결과를 돌아봄', closed: true });
    expect(decisionRecord({ ...decision, review_on: null }, TODAY).detail).toBeNull();
  });
});

describe('record search and links', () => {
  const records = [
    goalRecord({ id: 1, title: '영어 공부', category: 'personal', status: 'done' }, TODAY),
    goalRecord({ id: 2, title: '공부 습관', category: 'personal' }, TODAY),
    taskRecord({ id: 3, title: '영어 단어 공부' }, TODAY),
  ];

  it('lists open records first, then the earliest match', () => {
    expect(searchRecords(records, '공부').map(r => r.id)).toEqual([2, 3, 1]);
    expect(searchRecords(records, '없는 말')).toEqual([]);
    expect(searchRecords(records, '', 2)).toHaveLength(2);
  });

  it('opens each record on its own screen', () => {
    expect(recordPath('goals', 2)).toBe('/plan/goals?record=2');
    expect(recordPath('pages', 9)).toBe('/reflect/notes/9');
    expect(recordPath('accounts', 1)).toBeNull();
    expect(isRecordTable('tasks')).toBe(true);
    expect(isRecordTable('pages')).toBe(false);
  });
});
