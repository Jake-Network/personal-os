'use client';

import { useState } from 'react';

import { type JSONContent } from '@tiptap/core';

import { restorePageRevision, useGetPageRevision, useListPageRevisions } from '@/api-client/generated/pages/pages';
import { type PageDetail } from '@/api-client/model';
import { useConfirm } from '@/components/confirm-dialog';
import { notify } from '@/components/notify';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { dateTime, relative } from '@/lib/utils/format';
import { cn } from '@/lib/utils';

import { newRequestId, pageErrorMessage } from '../api';
import { NoteEditor } from '../editor';

const REASON: Record<string, string> = { create: '만듦', edit: '편집', restore: '복원' };

/** Revision history: pick a saved version, preview it read-only, and restore it as a new version. */
export function RevisionSheet({
  open,
  onOpenChange,
  pageId,
  currentVersion,
  canRestore,
  onRestored,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pageId: number;
  currentVersion: () => number;
  canRestore: () => boolean;
  onRestored: (page: PageDetail) => void;
}) {
  const revisions = useListPageRevisions(pageId, { query: { enabled: open } });
  const [selected, setSelected] = useState<number | null>(null);
  const activeId = selected ?? revisions.data?.[0]?.id ?? null;
  const detail = useGetPageRevision(pageId, activeId ?? 0, { query: { enabled: open && activeId !== null } });
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();

  const restore = async () => {
    if (activeId === null) return;
    if (!canRestore()) {
      notify.error('저장되지 않은 변경이 있습니다. 저장된 뒤에 다시 시도하세요.');
      return;
    }
    const ok = await confirm({
      title: '이 버전으로 되돌릴까요?',
      description: '지금 내용은 수정 기록에 남고, 고른 버전의 제목과 본문이 새 버전으로 저장됩니다.',
      confirmLabel: '되돌리기',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const page = await restorePageRevision(pageId, activeId, { request_id: newRequestId(), expected_version: currentVersion() });
      notify.success('선택한 버전으로 되돌렸습니다.');
      onRestored(page);
      onOpenChange(false);
    } catch (error) {
      notify.error(pageErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side='right' size='xl' className='flex flex-col p-0'>
        <div className='flex items-center gap-3 border-b px-5 py-3'>
          <SheetTitle>수정 기록</SheetTitle>
        </div>
        <div className='grid min-h-0 flex-1 grid-cols-[220px_minmax(0,1fr)]'>
          <ul className='min-h-0 overflow-y-auto border-r p-2' aria-label='저장된 버전'>
            {revisions.isLoading && <li className='p-2 text-xs text-muted-foreground'>불러오는 중…</li>}
            {revisions.isError && <li className='p-2 text-xs text-destructive'>수정 기록을 불러오지 못했습니다.</li>}
            {revisions.data?.map((revision, index) => (
              <li key={revision.id}>
                <button
                  type='button'
                  onClick={() => setSelected(revision.id)}
                  aria-current={revision.id === activeId}
                  className={cn(
                    'w-full rounded-md px-2 py-1.5 text-left hover:bg-muted',
                    revision.id === activeId && 'bg-accent text-accent-foreground',
                  )}>
                  <span className='block text-ui'>{dateTime(revision.updated_at)}</span>
                  <span className='block text-xs text-muted-foreground'>
                    {index === 0 ? '현재 · ' : ''}
                    {REASON[revision.reason] ?? revision.reason} · {relative(revision.updated_at)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className='flex min-h-0 flex-col'>
            <div className='min-h-0 flex-1 overflow-y-auto px-8 py-6'>
              {detail.data ? (
                <>
                  <h1 className='mb-4 text-[28px] font-bold leading-tight'>{detail.data.title || '제목 없음'}</h1>
                  <NoteEditor
                    key={detail.data.id + ':' + detail.data.updated_at}
                    initialContent={detail.data.content as JSONContent}
                    editable={false}
                  />
                </>
              ) : (
                <p className='text-ui text-muted-foreground'>{activeId === null ? '저장된 버전이 없습니다.' : '불러오는 중…'}</p>
              )}
            </div>
            <div className='flex justify-end gap-2 border-t px-5 py-3'>
              <Button onClick={() => onOpenChange(false)}>닫기</Button>
              <Button variant='primary' disabled={busy || activeId === null || activeId === revisions.data?.[0]?.id} onClick={() => void restore()}>
                이 버전으로 되돌리기
              </Button>
            </div>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
