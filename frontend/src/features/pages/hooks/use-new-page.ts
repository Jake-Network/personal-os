'use client';

import { useCallback } from 'react';

import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';

import { getListCareerRecordsQueryOptions } from '@/api-client/generated/career/career';
import { createPage } from '@/api-client/generated/pages/pages';
import { getListGoalsQueryOptions, getListTasksQueryOptions } from '@/api-client/generated/personal-data/personal-data';
import { type PageCreateContent, type PageDetail } from '@/api-client/model';
import { notify } from '@/components/notify';
import { todayKey } from '@/lib/utils/zoned';

import { invalidatePageLists, newRequestId, pageErrorMessage, pageHref } from '../api';
import { goalRecord, type LiveRecord, projectRecord, type RecordTable, taskRecord } from '../record-links';
import { BLANK_TEMPLATE, type PageTemplate, type TemplateContext } from '../templates';

export interface NewPageOptions {
  parentId?: number | null;
  template?: PageTemplate;
  title?: string;
  /** Navigate to the new page (default true). */
  open?: boolean;
}

/** Reads the record lists a template lists live; a list that fails is reported to the template, not left empty. */
export async function templateContext(queryClient: QueryClient, tables: RecordTable[]): Promise<TemplateContext> {
  const today = todayKey();
  const readers: Partial<Record<RecordTable, () => Promise<LiveRecord[]>>> = {
    goals: async () => (await queryClient.fetchQuery(getListGoalsQueryOptions())).map(row => goalRecord(row, today)),
    tasks: async () => (await queryClient.fetchQuery(getListTasksQueryOptions())).map(row => taskRecord(row, today)),
    career_records: async () =>
      (await queryClient.fetchQuery(getListCareerRecordsQueryOptions({ kind: 'project' }))).map(row => projectRecord(row)),
  };
  const wanted = tables.filter(table => readers[table]);
  const results = await Promise.allSettled(wanted.map(table => readers[table]!()));
  const context: TemplateContext = { records: [], today, failed: [] };
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') context.records.push(...result.value);
    else context.failed.push(wanted[index]);
  });
  return context;
}

/** Creates a page (optionally from a template or under a parent) and opens it. */
export function useNewPage() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useCallback(
    async ({ parentId = null, template = BLANK_TEMPLATE, title, open = true }: NewPageOptions = {}): Promise<PageDetail | undefined> => {
      try {
        const context = template.liveRecords?.length ? await templateContext(queryClient, template.liveRecords) : undefined;
        const page = await createPage({
          request_id: newRequestId(),
          parent_id: parentId,
          title: title ?? template.title ?? '',
          kind: template.kind,
          icon: template.id === BLANK_TEMPLATE.id ? null : template.icon,
          status: template.status ?? null,
          content: template.content(context) as PageCreateContent,
        });
        await invalidatePageLists(queryClient);
        if (open) router.push(pageHref(page.id));
        return page;
      } catch (error) {
        notify.error(pageErrorMessage(error));
        return undefined;
      }
    },
    [queryClient, router],
  );
}
