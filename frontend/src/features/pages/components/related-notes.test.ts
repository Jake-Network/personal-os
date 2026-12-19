import { describe, expect, it } from 'vitest';

import { MAX_PAGE_TITLE, noteTitle, pendingNote, relatedNoteBody } from './related-notes';

describe('related note creation', () => {
  it('fits a long company · role title within the page title limit, by code points', () => {
    const long = `${'가'.repeat(150)} · ${'😀'.repeat(150)}`;
    const title = noteTitle(long);
    expect([...title]).toHaveLength(MAX_PAGE_TITLE);
    expect(title.endsWith('…')).toBe(true);
    expect(noteTitle('회사 · 직무')).toBe('회사 · 직무');
    expect([...(relatedNoteBody('job_applications', 1, long).title ?? '')].length).toBeLessThanOrEqual(MAX_PAGE_TITLE);
  });

  it('keeps the same request for the same record until it is settled', () => {
    const first = pendingNote(null, 'goals', 3, '목표');
    expect(pendingNote(first, 'goals', 3, '목표')).toBe(first);
    expect(pendingNote(first, 'goals', 3, '바뀐 제목').body.request_id).toBe(first.body.request_id);
    const other = pendingNote(first, 'goals', 4, '다른 목표');
    expect(other.body.request_id).not.toBe(first.body.request_id);
    expect(pendingNote(null, 'goals', 3, '목표').body.request_id).not.toBe(first.body.request_id);
  });
});
