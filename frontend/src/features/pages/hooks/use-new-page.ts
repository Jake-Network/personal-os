'use client';

import { useCallback } from 'react';

import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';

import { createPage } from '@/api-client/generated/pages/pages';
import { type PageCreateContent, type PageDetail } from '@/api-client/model';
import { notify } from '@/components/notify';

import { invalidatePageLists, newRequestId, pageErrorMessage, pageHref } from '../api';
import { BLANK_TEMPLATE, type PageTemplate } from '../templates';

export interface NewPageOptions {
  parentId?: number | null;
  template?: PageTemplate;
  title?: string;
  /** Navigate to the new page (default true). */
  open?: boolean;
}

/** Creates a page (optionally from a template or under a parent) and opens it. */
export function useNewPage() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useCallback(
    async ({ parentId = null, template = BLANK_TEMPLATE, title, open = true }: NewPageOptions = {}): Promise<PageDetail | undefined> => {
      try {
        const page = await createPage({
          request_id: newRequestId(),
          parent_id: parentId,
          title: title ?? template.title ?? '',
          kind: template.kind,
          icon: template.id === BLANK_TEMPLATE.id ? null : template.icon,
          status: template.status ?? null,
          content: template.content() as PageCreateContent,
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
