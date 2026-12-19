'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import { type QueryClient, useQueryClient } from '@tanstack/react-query';

import { getGetPageQueryKey, getGetPageTreeQueryKey, getListPagesQueryKey, updatePage } from '@/api-client/generated/pages/pages';
import { type PageDetail, type PagePatchContent, type PageSummary } from '@/api-client/model';
import { notify } from '@/components/notify';

import { isConflict, isRejected, isUnreachable, newRequestId, pageErrorMessage } from '../api';
import { type PageFields, SaveQueue, type SaveStatus } from './save-queue';

const SUMMARY_FIELDS = ['title', 'icon', 'kind', 'record_date', 'status', 'tags', 'goal_id', 'project_id', 'application_id', 'decision_id'];

interface SaveState {
  status: SaveStatus;
  errorText: string | null;
}

interface SaveSession {
  pageId: number;
  queue: SaveQueue<PageDetail>;
  state: SaveState;
  /** The open editor's subscriptions; empty while the page is not open. */
  listeners: Set<() => void>;
  subscribe: (listener: () => void) => () => void;
}

/**
 * Open save sessions by page. A session whose edits are not saved (a conflict, an error, a save still running) outlives
 * the editor, so leaving the note inside the app and coming back finds the draft where it was. Kept in memory only:
 * page text never goes to browser storage. A full reload is covered by the beforeunload warning.
 */
const sessions = new Map<number, SaveSession>();
let unloadWarning = false;

function warnOnUnload() {
  if (unloadWarning || typeof window === 'undefined') return;
  unloadWarning = true;
  window.addEventListener('beforeunload', event => {
    let dirty = false;
    sessions.forEach(({ queue }) => {
      queue.flush();
      dirty ||= queue.dirty;
    });
    if (dirty) event.preventDefault();
  });
}

function createSession(page: PageDetail, queryClient: QueryClient): SaveSession {
  const listeners = new Set<() => void>();
  const session: SaveSession = {
    pageId: page.id,
    queue: null as unknown as SaveQueue<PageDetail>,
    state: { status: 'saved', errorText: null },
    listeners,
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  session.queue = new SaveQueue<PageDetail>({
    version: page.version,
    newRequestId,
    isConflict,
    isUnreachable,
    isRejected,
    send: (fields, requestId, expected) =>
      updatePage(page.id, {
        ...fields,
        content: fields.content as PagePatchContent | undefined,
        request_id: requestId,
        expected_version: expected,
      }),
    onStatus: (next, error) => {
      session.state = { status: next, errorText: error && next !== 'conflict' ? pageErrorMessage(error) : null };
      listeners.forEach(listener => listener());
      // Finished in the background after the editor closed: nothing is left to keep.
      if (!listeners.size && next === 'saved' && sessions.get(page.id) === session) sessions.delete(page.id);
    },
    onSaved: (result, fields) => {
      // The editor keeps its own state; the caches only follow so other views and the next load are current.
      queryClient.setQueryData<PageDetail>(getGetPageQueryKey(page.id), result);
      // The tree row carries the version the next drag sends, so it follows every save, body-only ones included.
      queryClient.setQueryData<PageSummary[]>(getGetPageTreeQueryKey(), list =>
        list?.map(item => (item.id === result.id ? { ...item, ...summaryOf(result) } : item)),
      );
      if (Object.keys(fields).some(f => SUMMARY_FIELDS.includes(f))) {
        void queryClient.invalidateQueries({ queryKey: [getListPagesQueryKey()[0]], refetchType: 'none' });
      }
    },
  });
  warnOnUnload();
  return session;
}

/**
 * A write of this page made elsewhere in this tab (a tree move, a restore from trash) succeeded: the open editor adopts
 * its version so its next save does not report a conflict with itself, and the page cache follows.
 */
export function acknowledgePageWrite(queryClient: QueryClient, result: PageDetail, expectedVersion: number) {
  sessions.get(result.id)?.queue.acknowledge(expectedVersion, result.version);
  queryClient.setQueryData<PageDetail>(getGetPageQueryKey(result.id), result);
}

/** Debounced, serial, idempotent saving of one open page. Call `discard` before reloading the page from the server. */
export function usePageSave(page: PageDetail) {
  const queryClient = useQueryClient();
  // A session left with unsaved edits is picked up again; a clean one starts over from this snapshot's version.
  const [session] = useState(() => {
    const parked = sessions.get(page.id);
    return parked && parked.queue.dirty ? parked : createSession(page, queryClient);
  });
  const { queue } = session;
  /** What was typed but not saved when this editor opened: the editor starts from it instead of the server copy. */
  const [draft] = useState(() => queue.unsaved());
  const { status, errorText } = useSyncExternalStore(
    session.subscribe,
    () => session.state,
    () => session.state,
  );

  useEffect(() => {
    sessions.set(session.pageId, session);
    return () => {
      // Leaving the page: send what was typed; the request finishes on its own.
      queue.flush();
      if (sessions.get(session.pageId) !== session) return; // discarded
      if (!queue.dirty) {
        sessions.delete(session.pageId);
        return;
      }
      // Checked after the commit, so a remount of the same editor (Strict Mode) does not announce anything.
      setTimeout(() => {
        const left = queue.currentStatus;
        if (!session.listeners.size && (left === 'conflict' || left === 'error')) {
          notify.info('저장하지 못한 변경이 있습니다. 이 페이지를 다시 열면 이어서 확인할 수 있습니다.');
        }
      }, 0);
    };
  }, [session, queue]);

  const edit = useCallback((fields: PageFields, delay = 700) => queue.edit(fields, delay), [queue]);
  return {
    status,
    errorText,
    draft,
    edit,
    flush: useCallback(() => queue.flush(), [queue]),
    retry: useCallback(() => queue.retry(), [queue]),
    unsaved: useCallback(() => queue.unsaved(), [queue]),
    whenSaved: useCallback(() => queue.whenSaved(), [queue]),
    currentVersion: useCallback(() => queue.currentVersion, [queue]),
    /** Drop the unsaved edits for good (the user chose the server's copy). */
    discard: useCallback(() => {
      queue.dispose();
      if (sessions.get(session.pageId) === session) sessions.delete(session.pageId);
    }, [queue, session]),
  };
}

function summaryOf(page: PageDetail): PageSummary {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { content, ...summary } = page;
  return summary;
}
