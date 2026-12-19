import { describe, expect, it } from 'vitest';

import { type PageSummary } from '@/api-client/model';
import { monthMatrix } from '@/components/calendar/calendar-utils';

import {
  collectTags,
  DEFAULT_SORT,
  filterPages,
  gridRange,
  groupByStatus,
  highlightParts,
  journalsByDay,
  journalTitle,
  nextSort,
  recentlyEdited,
  reviewQueue,
  STALE_DAYS,
  indexPollInterval,
  INDEX_POLL_MS,
  sortPages,
  statusColumn,
} from './views';

let nextId = 1;
const page = (over: Partial<PageSummary> = {}): PageSummary => ({
  id: nextId++,
  parent_id: null,
  position: 0,
  title: '',
  icon: null,
  kind: 'note',
  record_date: null,
  status: null,
  tags: [],
  goal_id: null,
  project_id: null,
  application_id: null,
  decision_id: null,
  version: 1,
  trashed_at: null,
  favorited_at: null,
  sharing_enabled: false,
  categories: [],
  index_status: 'ready',
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  ...over,
});
const ids = (pages: PageSummary[]) => pages.map(p => p.id);

describe('statusColumn / groupByStatus', () => {
  it('puts unknown or missing statuses in the none column', () => {
    expect(statusColumn({ status: 'done' })).toBe('done');
    expect(statusColumn({ status: null })).toBe('none');
    expect(statusColumn({ status: 'weird' })).toBe('none');
  });

  it('groups in order and honours optimistic overrides', () => {
    const a = page({ status: 'active' });
    const b = page({ status: 'done' });
    const c = page();
    const d = page({ status: 'active' });
    const groups = groupByStatus([a, b, c, d], { [d.id]: 'on_hold' });
    expect(ids(groups.active)).toEqual([a.id]);
    expect(ids(groups.on_hold)).toEqual([d.id]);
    expect(ids(groups.done)).toEqual([b.id]);
    expect(ids(groups.none)).toEqual([c.id]);
  });
});

describe('filterPages', () => {
  const note = page({ kind: 'note', status: 'active', tags: ['일'] });
  const journal = page({ kind: 'journal', tags: ['개인'] });
  const meeting = page({ kind: 'meeting', status: 'done', tags: ['일', '팀'] });
  const all = [note, journal, meeting];

  it('treats empty lists as any', () => {
    expect(ids(filterPages(all, { kinds: [], statuses: [], tags: [] }))).toEqual(ids(all));
  });

  it('combines kind, status and tag filters', () => {
    expect(ids(filterPages(all, { kinds: ['note', 'meeting'], statuses: [], tags: [] }))).toEqual([note.id, meeting.id]);
    expect(ids(filterPages(all, { kinds: [], statuses: ['none'], tags: [] }))).toEqual([journal.id]);
    expect(ids(filterPages(all, { kinds: [], statuses: [], tags: ['팀', '개인'] }))).toEqual([journal.id, meeting.id]);
    expect(ids(filterPages(all, { kinds: ['note'], statuses: ['done'], tags: [] }))).toEqual([]);
  });

  it('collects distinct tags in Korean order', () => {
    expect(collectTags(all)).toEqual(['개인', '일', '팀']);
  });
});

describe('sortPages', () => {
  const older = page({ title: '나무', record_date: '2026-11-02', status: 'done', updated_at: '2026-12-01T00:00:00Z' });
  const newer = page({ title: '가방', status: 'active', updated_at: '2026-12-05T00:00:00Z' });
  const middle = page({ title: '', record_date: '2026-12-10', updated_at: '2026-12-03T00:00:00Z' });
  const all = [older, newer, middle];

  it('defaults to most recently edited first', () => {
    expect(ids(sortPages(all, DEFAULT_SORT))).toEqual([newer.id, middle.id, older.id]);
    expect(ids(recentlyEdited(all, 2))).toEqual([newer.id, middle.id]);
  });

  it('sorts titles with untitled pages by their fallback label', () => {
    // '제목 없음' sorts after 가방/나무 in Korean collation.
    expect(ids(sortPages(all, { key: 'title', dir: 'asc' }))).toEqual([newer.id, older.id, middle.id]);
  });

  it('keeps empty values last in both directions', () => {
    expect(ids(sortPages(all, { key: 'record_date', dir: 'asc' }))).toEqual([older.id, middle.id, newer.id]);
    expect(ids(sortPages(all, { key: 'record_date', dir: 'desc' }))).toEqual([middle.id, older.id, newer.id]);
    expect(ids(sortPages(all, { key: 'status', dir: 'asc' }))).toEqual([newer.id, older.id, middle.id]);
    expect(ids(sortPages(all, { key: 'status', dir: 'desc' }))).toEqual([older.id, newer.id, middle.id]);
  });

  it('does not mutate its input', () => {
    const copy = [...all];
    sortPages(all, { key: 'title', dir: 'desc' });
    expect(all).toEqual(copy);
  });

  it('flips the same column and starts new columns at their natural direction', () => {
    expect(nextSort({ key: 'title', dir: 'asc' }, 'title')).toEqual({ key: 'title', dir: 'desc' });
    expect(nextSort({ key: 'title', dir: 'asc' }, 'updated_at')).toEqual({ key: 'updated_at', dir: 'desc' });
    expect(nextSort(DEFAULT_SORT, 'kind')).toEqual({ key: 'kind', dir: 'asc' });
  });
});

describe('journal calendar helpers', () => {
  it('covers the whole Monday-first grid as a half-open range', () => {
    // December 2026 starts on a Tuesday; six weeks end on Sunday 2027-01-10.
    expect(gridRange(monthMatrix('2026-12-01'))).toEqual({ date_from: '2026-11-30', date_to: '2027-01-11' });
  });

  it('maps journals by record date, ignoring other kinds and undated pages', () => {
    const j1 = page({ kind: 'journal', record_date: '2026-12-18' });
    const stale = page({ kind: 'journal', record_date: '2026-12-19', updated_at: '2026-12-01T00:00:00Z' });
    const fresh = page({ kind: 'journal', record_date: '2026-12-19', updated_at: '2026-12-19T00:00:00Z' });
    const note = page({ kind: 'note', record_date: '2026-12-17' });
    const undated = page({ kind: 'journal' });
    const days = journalsByDay([j1, stale, fresh, note, undated]);
    expect([...days.keys()].sort()).toEqual(['2026-12-18', '2026-12-19']);
    expect(days.get('2026-12-19')?.id).toBe(fresh.id);
  });

  it('hides the default date title', () => {
    expect(journalTitle({ title: '2026-12-19', record_date: '2026-12-19' })).toBeNull();
    expect(journalTitle({ title: '  ', record_date: '2026-12-19' })).toBeNull();
    expect(journalTitle({ title: '첫눈', record_date: '2026-12-19' })).toBe('첫눈');
  });
});

describe('highlightParts', () => {
  it('marks every case-insensitive match and keeps the original text', () => {
    expect(highlightParts('React와 react', 'REACT')).toEqual([
      { text: 'React', match: true },
      { text: '와 ', match: false },
      { text: 'react', match: true },
    ]);
  });

  it('returns the whole text for an empty term and nothing for empty text', () => {
    expect(highlightParts('회의록', ' ')).toEqual([{ text: '회의록', match: false }]);
    expect(highlightParts('', '회의')).toEqual([]);
  });

  it('handles regex characters literally', () => {
    expect(highlightParts('a+b (c)', '(c)')).toEqual([
      { text: 'a+b ', match: false },
      { text: '(c)', match: true },
    ]);
  });
});

describe('reviewQueue', () => {
  const now = Date.parse('2026-12-19T12:00:00Z');

  it('lists active and on-hold pages together, oldest first, and leaves out journals and pages without a status', () => {
    const fresh = page({ status: 'active', updated_at: '2026-12-18T12:00:00Z' });
    const stale = page({ status: 'active', updated_at: '2026-11-30T12:00:00Z' });
    const held = page({ status: 'on_hold', updated_at: '2026-10-01T00:00:00Z' });
    const heldFresh = page({ status: 'on_hold', updated_at: '2026-12-15T12:00:00Z' });
    const journal = page({ kind: 'journal', status: 'active', updated_at: '2026-10-01T00:00:00Z' });
    const done = page({ status: 'done' });
    const none = page();
    const queue = reviewQueue([fresh, heldFresh, stale, held, journal, done, none], now);
    expect(queue.map(item => item.page.id)).toEqual([held.id, stale.id, heldFresh.id, fresh.id]);
    expect(queue.map(item => [item.idleDays, item.stale])).toEqual([
      [79, true],
      [19, true],
      [4, false],
      [1, false],
    ]);
  });

  it('applies the same staleness threshold to active and on-hold pages', () => {
    const at = new Date(now - STALE_DAYS * 86_400_000).toISOString();
    const queue = reviewQueue([page({ status: 'active', updated_at: at }), page({ status: 'on_hold', updated_at: at })], now);
    expect(queue.map(item => item.stale)).toEqual([true, true]);
  });

  it('counts a page edited a moment ago as zero days and never negative', () => {
    const future = page({ status: 'active', updated_at: '2026-12-20T00:00:00Z' });
    expect(reviewQueue([future], now)[0].idleDays).toBe(0);
  });
});

describe('indexPollInterval', () => {
  it('re-reads a shared page only while its index is pending or processing', () => {
    expect(indexPollInterval({ sharing_enabled: true, index_status: 'pending' })).toBe(INDEX_POLL_MS);
    expect(indexPollInterval({ sharing_enabled: true, index_status: 'processing' })).toBe(INDEX_POLL_MS);
    for (const status of ['ready', 'text_only', 'failed']) expect(indexPollInterval({ sharing_enabled: true, index_status: status })).toBe(false);
    expect(indexPollInterval({ sharing_enabled: false, index_status: 'pending' })).toBe(false);
    expect(indexPollInterval(undefined)).toBe(false);
  });
});
