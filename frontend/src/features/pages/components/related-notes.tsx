'use client';

import { type MouseEvent, useRef, useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { NotebookPen } from 'lucide-react';

import { createPage, useListRecordReferences } from '@/api-client/generated/pages/pages';
import { type PageCreate, type PageCreateContent } from '@/api-client/model';
import { notify } from '@/components/notify';
import { Skeleton } from '@/components/skeleton';
import { Button } from '@/components/ui/button';
import { relative } from '@/lib/utils/format';

import { invalidatePageLists, isRejected, KIND_LABEL, newRequestId, pageErrorMessage, pageHref, untitled } from '../api';
import { PROPERTY_FIELD, type RecordTable } from '../record-links';
import { PageIcon } from './page-icon';

const MAX_SHOWN = 5;
/** The server's page title limit (`PageCreate.title`, counted in code points). */
export const MAX_PAGE_TITLE = 200;

/** A record's name as a page title: a long one (company · role) is cut with an ellipsis to fit the limit. */
export function noteTitle(title: string, max = MAX_PAGE_TITLE): string {
  const chars = [...title];
  return chars.length <= max ? title : `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}

/** The body of a new note about a record: records without a page property are linked by a mention instead. */
export function relatedNoteBody(table: RecordTable, id: number, title: string): PageCreate {
  const field = PROPERTY_FIELD[table];
  const content: PageCreateContent = field
    ? { type: 'doc', content: [] }
    : { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'recordMention', attrs: { table, id, label: title } }, { type: 'text', text: ' ' }] }] };
  return {
    request_id: newRequestId(),
    title: noteTitle(title),
    kind: table === 'career_records' ? 'project_log' : 'note',
    status: table === 'career_records' ? 'active' : null,
    ...(field ? { [field]: id } : {}),
    content,
  };
}

export interface PendingNote {
  key: string;
  body: PageCreate;
}

/**
 * The create request for a record's note. Until the server confirms or refuses it, the same request (same ID) is sent
 * again, so a lost response cannot create a second note.
 */
export function pendingNote(pending: PendingNote | null, table: RecordTable, id: number, title: string): PendingNote {
  const key = `${table}:${id}`;
  return pending?.key === key ? pending : { key, body: relatedNoteBody(table, id, title) };
}

/** A plain left click, which the app handles; modified clicks open a new tab and leave this one as it is. */
const plainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/**
 * "Notes about this": pages that mention the record or link it by property, newest first, with the mentioning line.
 * Shown inside a record's sheet; local display only (pages never reach the advisor in this phase).
 */
export function RelatedNotes({
  table,
  id,
  title,
  beforeLeave,
}: {
  table: RecordTable;
  id: number;
  title: string;
  /** Asked before opening or creating a note navigates away, e.g. to keep unsaved edits in the surrounding form. */
  beforeLeave?: () => Promise<boolean>;
}) {
  const references = useListRecordReferences({ table, id });
  const queryClient = useQueryClient();
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const pending = useRef<PendingNote | null>(null);
  const [showAll, setShowAll] = useState(false);
  const rows = references.data ?? [];
  const shown = showAll ? rows : rows.slice(0, MAX_SHOWN);

  const write = async () => {
    if (beforeLeave && !(await beforeLeave())) return;
    setCreating(true);
    const request = (pending.current = pendingNote(pending.current, table, id, title));
    try {
      const page = await createPage(request.body);
      pending.current = null;
      await invalidatePageLists(queryClient);
      router.push(pageHref(page.id));
    } catch (error) {
      // Refused (4xx): nothing was created, so the next click may start a new request. Otherwise it is the same one.
      if (isRejected(error) && pending.current === request) pending.current = null;
      notify.error(pageErrorMessage(error));
    } finally {
      setCreating(false);
    }
  };

  const open = async (event: MouseEvent, href: string) => {
    if (!beforeLeave || !plainClick(event)) return;
    event.preventDefault();
    if (await beforeLeave()) router.push(href);
  };

  return (
    <section aria-label='관련 기록' className='rounded-lg border p-3'>
      <div className='mb-1 flex items-center gap-2'>
        <h3 className='flex-1 text-ui font-semibold'>
          관련 기록{rows.length > 0 && <span className='ml-1 font-normal tabular-nums text-faint'>{rows.length}</span>}
        </h3>
        <Button size='sm' disabled={creating} aria-busy={creating} onClick={() => void write()}>
          <NotebookPen aria-hidden />
          {creating ? '만드는 중…' : '노트 쓰기'}
        </Button>
      </div>
      {references.isPending ? (
        <Skeleton className='h-9 w-full' />
      ) : references.isError ? (
        <p className='flex items-center gap-2 text-xs text-destructive'>
          관련 기록을 불러오지 못했습니다.
          <Button size='sm' variant='ghost' onClick={() => void references.refetch()}>
            다시 시도
          </Button>
        </p>
      ) : rows.length === 0 ? (
        <p className='text-xs text-faint'>이 항목을 연결하거나 @로 언급한 노트가 없습니다.</p>
      ) : (
        <>
          <ul className='flex flex-col'>
            {shown.map(row => (
              <li key={row.page.id}>
                <Link
                  href={pageHref(row.page.id)}
                  onClick={event => void open(event, pageHref(row.page.id))}
                  className='block rounded-md px-1.5 py-1 hover:bg-muted'>
                  <span className='flex items-center gap-1.5 text-ui'>
                    <PageIcon page={row.page} />
                    <span className='min-w-0 flex-1 truncate'>{untitled(row.page)}</span>
                    <span className='shrink-0 text-xs text-faint'>
                      {KIND_LABEL[row.page.kind] ?? row.page.kind} · {relative(row.page.updated_at)}
                    </span>
                  </span>
                  {row.context && <span className='mt-0.5 line-clamp-2 pl-6 text-xs text-muted-foreground'>{row.context}</span>}
                </Link>
              </li>
            ))}
          </ul>
          {rows.length > MAX_SHOWN && (
            <Button size='sm' variant='ghost' className='mt-1' aria-expanded={showAll} onClick={() => setShowAll(v => !v)}>
              {showAll ? '접기' : `${rows.length - MAX_SHOWN}개 더 보기`}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
