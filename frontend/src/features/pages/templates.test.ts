import { describe, expect, it } from 'vitest';

import { goalRecord, projectRecord, taskRecord } from './record-links';
import { dueSoon, inProgress, PAGE_TEMPLATES, type TemplateContext } from './templates';

const TODAY = '2026-12-19';
const weekly = PAGE_TEMPLATES.find(t => t.id === 'weekly-review')!;
const daily = PAGE_TEMPLATES.find(t => t.id === 'daily-plan')!;

const context = (over: Partial<TemplateContext> = {}): TemplateContext => ({
  today: TODAY,
  failed: [],
  records: [
    goalRecord({ id: 1, title: '마라톤', category: 'health' }, TODAY),
    goalRecord({ id: 2, title: '끝난 목표', category: 'health', status: 'done' }, TODAY),
    projectRecord({ id: 3, kind: 'project', title: '검색 개선', progress: 'active' } as never),
    taskRecord({ id: 4, title: '지난 일', due_on: '2026-12-10' }, TODAY),
    taskRecord({ id: 5, title: '내일 일', due_on: '2026-12-20' }, TODAY),
    taskRecord({ id: 6, title: '다음 주 일', due_on: '2026-12-26' }, TODAY),
    taskRecord({ id: 7, title: '끝난 일', due_on: '2026-12-18', status: 'done' }, TODAY),
  ],
  ...over,
});

const mentions = (doc: unknown) => JSON.stringify(doc).match(/"recordMention","attrs":\{[^}]*\}/g) ?? [];

describe('templates with live sections', () => {
  it('picks the open goals and projects, and the open tasks due by tomorrow', () => {
    expect(inProgress(context()).map(r => r.id)).toEqual([1, 3]);
    expect(dueSoon(context()).map(r => r.id)).toEqual([4, 5]);
  });

  it('lists them as mentions that keep only the reference and the label', () => {
    const doc = weekly.content(context());
    expect(mentions(doc)).toEqual(['"recordMention","attrs":{"table":"goals","id":1,"label":"마라톤"}', '"recordMention","attrs":{"table":"career_records","id":3,"label":"검색 개선"}']);
    expect(JSON.stringify(doc)).not.toContain('진행 중 ·');
    expect(mentions(daily.content(context()))).toHaveLength(2);
  });

  it('says when nothing is in progress', () => {
    const doc = JSON.stringify(weekly.content(context({ records: [] })));
    expect(doc).toContain('진행 중인 목표나 프로젝트가 없습니다');
  });

  it('says the records could not be read instead of showing an empty list', () => {
    const doc = JSON.stringify(weekly.content(context({ records: [], failed: ['goals'] })));
    expect(doc).toContain('불러오지 못해');
    expect(doc).not.toContain('진행 중인 목표나 프로젝트가 없습니다');
  });

  it('still works without a context (no live section)', () => {
    expect(JSON.stringify(weekly.content())).not.toContain('진행 중인 목표와 프로젝트');
    expect(mentions(daily.content())).toEqual([]);
  });
});
