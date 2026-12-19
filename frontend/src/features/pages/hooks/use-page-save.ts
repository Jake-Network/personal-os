'use client';

import { useCallback, useEffect, useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';

import { getGetPageQueryKey, getGetPageTreeQueryKey, getListPagesQueryKey, updatePage } from '@/api-client/generated/pages/pages';
import { type PageDetail, type PagePatchContent, type PageSummary } from '@/api-client/model';

import { isConflict, isUnreachable, newRequestId, pageErrorMessage } from '../api';
import { type PageFields, SaveQueue, type SaveStatus } from './save-queue';

const SUMMARY_FIELDS = ['title', 'icon', 'kind', 'record_date', 'status', 'tags', 'goal_id', 'project_id', 'application_id', 'decision_id'];

/** Debounced, serial, idempotent saving of one open page. Recreate it (key) after reloading the page. */
export function usePageSave(page: PageDetail) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<SaveStatus>('saved');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [queue] = useState(
    () =>
      new SaveQueue<PageDetail>({
        version: page.version,
        newRequestId,
        isConflict,
        isUnreachable,
        send: (fields, requestId, expected) =>
          updatePage(page.id, {
            ...fields,
            content: fields.content as PagePatchContent | undefined,
            request_id: requestId,
            expected_version: expected,
          }),
        onStatus: (next, error) => {
          setStatus(next);
          setErrorText(error && next !== 'conflict' ? pageErrorMessage(error) : null);
        },
        onSaved: (result, fields) => {
          // The editor keeps its own state; the cache only follows so other views and the next load are current.
          queryClient.setQueryData<PageDetail>(getGetPageQueryKey(page.id), result);
          if (Object.keys(fields).some(f => SUMMARY_FIELDS.includes(f))) {
            queryClient.setQueryData<PageSummary[]>(getGetPageTreeQueryKey(), list =>
              list?.map(item => (item.id === result.id ? { ...item, ...summaryOf(result) } : item)),
            );
            void queryClient.invalidateQueries({ queryKey: [getListPagesQueryKey()[0]], refetchType: 'none' });
          }
        },
      }),
  );

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      queue.flush();
      if (queue.dirty) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      // Leaving the page: send what was typed; the request finishes on its own.
      queue.flush();
    };
  }, [queue]);

  const edit = useCallback((fields: PageFields, delay = 700) => queue.edit(fields, delay), [queue]);
  return {
    status,
    errorText,
    edit,
    flush: useCallback(() => queue.flush(), [queue]),
    retry: useCallback(() => queue.retry(), [queue]),
    unsaved: useCallback(() => queue.unsaved(), [queue]),
  };
}

function summaryOf(page: PageDetail): PageSummary {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { content, ...summary } = page;
  return summary;
}
