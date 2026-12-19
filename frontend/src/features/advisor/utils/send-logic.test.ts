import { describe, expect, it } from 'vitest';

import type { RunCreate } from '@/api-client/model';

import { ACCEPTED_RUN_RESET, documentOptionsOf, initialDraft, planRunRequest, submitBlock } from './send-logic';

const base = {
  text: '퇴사해도 될까?',
  locked: false,
  sending: false,
  busy: false,
  waiting: false,
  providerNeedsSetup: false,
  forcedOnCount: 0,
  hasBaseline: false,
  webSearch: false,
  webQuery: '',
};

describe('advisor send logic', () => {
  it('blocks duplicate submits while a send is in flight or a run is executing', () => {
    expect(submitBlock(base)).toBeNull();
    expect(submitBlock({ ...base, locked: true })).toBe('locked');
    expect(submitBlock({ ...base, sending: true })).toBe('locked');
    expect(submitBlock({ ...base, busy: true })).toBe('busy');
    // A clarification answer is allowed while the run waits for it.
    expect(submitBlock({ ...base, busy: true, waiting: true })).toBeNull();
    expect(submitBlock({ ...base, text: '  ' })).toBe('empty');
  });

  it('waits for the adjusted sharing preview and a public query before a new question', () => {
    expect(submitBlock({ ...base, forcedOnCount: 1 })).toBe('share_pending');
    expect(submitBlock({ ...base, forcedOnCount: 1, hasBaseline: true })).toBeNull();
    expect(submitBlock({ ...base, webSearch: true })).toBe('web_query');
    expect(submitBlock({ ...base, webSearch: true, waiting: true, busy: true })).toBeNull();
  });

  it('starts every conversation view with a fresh draft', () => {
    expect(initialDraft(12, '3')).toMatchObject({ documentIds: null, webSearch: false, depth: 'auto', historyCompany: '' });
    expect(initialDraft(null, '3').documentIds).toEqual([3]);
    expect(initialDraft(null, 'x').documentIds).toBeNull();
    expect(documentOptionsOf({ ...initialDraft(null, null), webSearch: false, webQuery: '비공개' }).web_query).toBeNull();
  });

  it('requires explicit automatic recording opt-in and resets it for another conversation', () => {
    const fresh = initialDraft(12, null);
    expect(fresh.allowDataRecording).toBe(false);
    expect(documentOptionsOf(fresh).allow_data_recording).toBe(false);
    expect(documentOptionsOf({ ...fresh, allowDataRecording: true }).allow_data_recording).toBe(true);
    expect(initialDraft(13, null).allowDataRecording).toBe(false);
    // Note search is a per-question consent: every new draft starts with it off.
    expect(documentOptionsOf(fresh).note_search).toBe(false);
    expect(documentOptionsOf({ ...fresh, noteSearch: true }).note_search).toBe(true);
    expect(initialDraft(null, '3').noteSearch).toBe(false);
    const previous = { conversationId: 12, body: { message: '오늘 10km 뛰었어', request_id: 'old', allow_data_recording: false } as RunCreate };
    expect(planRunRequest(previous, { ...previous.body, request_id: 'new', allow_data_recording: true } as RunCreate, 12)).toEqual({ action: 'reconcile' });
  });

  it('clears note-search consent after an accepted run but keeps it for an uncertain retry', () => {
    const draft = { ...initialDraft(7, null), noteSearch: true, webSearch: true, webQuery: '회사', depth: 'deep' as const, historyCompany: 'A' };
    const next = { ...draft, ...ACCEPTED_RUN_RESET };
    expect(documentOptionsOf(next).note_search).toBe(false);
    expect(next).toMatchObject({ webSearch: false, webQuery: '', depth: 'deep', historyCompany: 'A' });
    // Acceptance unknown: the draft is untouched, so the retry is the very same request (same ID, note search on).
    const body = { message: 'q', request_id: 'old', ...documentOptionsOf(draft) } as RunCreate;
    const retry = planRunRequest({ conversationId: 7, body }, { ...body, request_id: 'new' } as RunCreate, 7);
    expect(retry).toEqual({ action: 'send', body });
    expect(retry.action === 'send' && retry.body.note_search).toBe(true);
    // Turning note search off before resending is a different request and must be reconciled first.
    expect(planRunRequest({ conversationId: 7, body }, { ...body, request_id: 'new', note_search: false } as RunCreate, 7)).toEqual({ action: 'reconcile' });
  });

  it('reuses an uncertain request only when nothing the user controls changed', () => {
    const previous = { conversationId: 5, body: { message: 'q', request_id: 'old', exclude: [], depth: 'auto', parent_revision: 1 } as RunCreate };
    const same = { ...previous.body, request_id: 'new', parent_revision: 2 } as RunCreate;
    expect(planRunRequest(previous, same, 5)).toEqual({ action: 'send', body: previous.body });
    const changedSharing = { ...same, exclude: ['financial'] } as RunCreate;
    expect(planRunRequest(previous, changedSharing, 5)).toEqual({ action: 'reconcile' });
    const changedDepth = { ...same, depth: 'deep' } as RunCreate;
    expect(planRunRequest(previous, changedDepth, 5)).toEqual({ action: 'reconcile' });
    expect(planRunRequest(previous, changedSharing, 6)).toEqual({ action: 'send', body: changedSharing });
    expect(planRunRequest(null, same, 5)).toEqual({ action: 'send', body: same });
  });
});
