'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';
import { type JSONContent } from '@tiptap/core';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { AlertTriangle, ChevronRight, Clock, Copy, Download, History, Link2, MoreHorizontal, RotateCcw, SmilePlus, Star, Trash2 } from 'lucide-react';

import {
  createPage,
  getGetPageQueryKey,
  listPages,
  purgePage,
  restorePage,
  uploadPageAttachment,
  useGetPage,
  useListPageBacklinks,
} from '@/api-client/generated/pages/pages';
import { type PageDetail, type PageSummary } from '@/api-client/model';
import { useConfirmChoice } from '@/components/confirm-dialog';
import { EmptyState } from '@/components/empty-state';
import { notify } from '@/components/notify';
import { Skeleton } from '@/components/skeleton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { dateTime, relative } from '@/lib/utils/format';
import { cn } from '@/lib/utils';

import { contentSignature } from '../content-signature';
import { exportUrl, invalidatePage, invalidatePageLists, newRequestId, pageErrorMessage, pageHref, PURGE_CONFIRM, untitled } from '../api';
import { type MentionTarget, NoteEditor, toMarkdown } from '../editor';
import { type PageFields } from '../hooks/save-queue';
import { acknowledgePageWrite, usePageSave } from '../hooks/use-page-save';
import { useRecordDirectory } from '../hooks/use-record-directory';
import { isRecordTable, RECORD_KIND, recordKey, recordPath, searchRecords } from '../record-links';
import { ancestors } from '../tree';
import { indexPollInterval } from '../views';
import { EmojiPicker } from './emoji-picker';
import { useWorkspace } from './notes-workspace';
import { PageIcon } from './page-icon';
import { PageProperties } from './page-properties';
import { usePageActions } from './page-tree';
import { RevisionSheet } from './revision-sheet';

export function PageView({ pageId }: { pageId: number }) {
  const query = useGetPage(pageId);
  const [reloadKey, setReloadKey] = useState(0);

  if (query.isLoading) {
    return (
      <div className='mx-auto max-w-[760px] px-6 pt-16 md:px-12'>
        <Skeleton className='mb-4 h-10 w-2/3' />
        <Skeleton className='mb-2 h-4 w-full' />
        <Skeleton className='h-4 w-5/6' />
      </div>
    );
  }
  if (query.isError || !query.data) {
    return (
      <div className='mx-auto max-w-[760px] px-6 pt-16'>
        <EmptyState title='페이지를 열 수 없습니다' action={<Button onClick={() => void query.refetch()}>다시 시도</Button>}>
          {pageErrorMessage(query.error)}
        </EmptyState>
      </div>
    );
  }
  return (
    <PageSession
      key={`${pageId}:${reloadKey}`}
      snapshot={query.data}
      onReload={async () => {
        await query.refetch();
        setReloadKey(k => k + 1);
      }}
    />
  );
}

/** One editing session of a page: the editor and the save queue start from the snapshot and never reset under the user. */
function PageSession({ snapshot, onReload }: { snapshot: PageDetail; onReload: () => Promise<void> }) {
  // Re-read while the index is pending or processing, so the status shown follows the worker.
  const live = useGetPage(snapshot.id, { query: { refetchInterval: query => indexPollInterval(query.state.data ?? snapshot) } }).data ?? snapshot;
  const { pages, titles, icons, toggle } = useWorkspace();
  const directory = useRecordDirectory();
  // Pages and structured records share the live chip maps; keys never collide (`${table}:${id}`).
  const mentionLabels = useMemo(() => ({ ...directory.labels, ...titles }), [directory.labels, titles]);
  const mentionIcons = useMemo(() => ({ ...directory.icons, ...icons }), [directory.icons, icons]);
  const router = useRouter();
  const queryClient = useQueryClient();
  const confirmChoice = useConfirmChoice();
  const actions = usePageActions();
  const save = usePageSave(snapshot);
  // Edits not saved when this page was last left (a conflict, a failed save) come back instead of the server copy.
  const [{ content: draftContent, title: draftTitle, ...draftFields }] = useState(save.draft);
  const initialContent = (draftContent ?? snapshot.content) as JSONContent;
  const [local, setLocal] = useState<PageFields>(draftFields);
  const [title, setTitle] = useState(draftTitle ?? snapshot.title);
  const [historyOpen, setHistoryOpen] = useState(false);
  const latestDoc = useRef<JSONContent>(initialContent);
  // What was last saved or queued; editor-only changes (block IDs, the trailing paragraph) do not save.
  const lastSignature = useRef(contentSignature(initialContent));
  const trashed = live.trashed_at !== null;
  const page = useMemo(() => ({ ...live, ...local, title }) as PageDetail, [live, local, title]);

  /** Load the server's copy: the unsaved edits are dropped for good (the conflict banner offers to copy them first). */
  const reload = async () => {
    save.discard();
    await onReload();
  };

  /** Server reads (duplicate, export) must see what the editor shows: wait for the save, or say why not. */
  const saveFirst = async () => {
    if (await save.whenSaved()) return true;
    notify.error('저장되지 않은 변경이 있습니다. 저장 문제를 먼저 해결하세요.');
    return false;
  };

  const change = useCallback(
    (fields: PageFields, delay = 0) => {
      setLocal(prev => ({ ...prev, ...fields }));
      save.edit(fields, delay);
    },
    [save],
  );

  const crumbs = ancestors(pages, page.id).slice(0, -1);
  const children = pages.filter(p => p.parent_id === page.id).sort((a, b) => a.position - b.position);

  const focusEditor = () => document.querySelector<HTMLElement>('#notes-canvas .ProseMirror')?.focus();

  const copyMine = async () => {
    const unsaved = save.unsaved();
    const doc = (unsaved.content as JSONContent | undefined) ?? latestDoc.current;
    const text = `# ${unsaved.title ?? title}\n\n${toMarkdown(doc)}`;
    try {
      await navigator.clipboard.writeText(text);
      notify.success('내 내용을 마크다운으로 복사했습니다.');
    } catch {
      notify.error('클립보드에 복사하지 못했습니다.');
    }
  };

  const restoreFromTrash = async () => {
    try {
      const before = save.currentVersion();
      const restored = await restorePage(page.id);
      // Restoring raised the version; this editor made that write, so its next save must not conflict with it.
      acknowledgePageWrite(queryClient, restored, before);
      await Promise.all([invalidatePageLists(queryClient), invalidatePage(queryClient, page.id)]);
      notify.success('페이지를 복원했습니다.');
    } catch (error) {
      notify.error(pageErrorMessage(error));
    }
  };

  const purge = async () => {
    const choice = await confirmChoice(PURGE_CONFIRM);
    if (!choice.ok) return;
    try {
      await purgePage(page.id, { purge_evidence: choice.option });
      queryClient.removeQueries({ queryKey: getGetPageQueryKey(page.id) });
      await invalidatePageLists(queryClient);
      router.push('/reflect/notes');
    } catch (error) {
      notify.error(pageErrorMessage(error));
    }
  };

  const editorProps = useMemo(
    () => ({
      uploadImage: async (file: File) => {
        const attachment = await uploadPageAttachment(snapshot.id, { file });
        return { attachmentId: attachment.id };
      },
      searchPages: async (q: string): Promise<MentionTarget[]> => {
        const rows = await listPages({ q: q || undefined, limit: 8 });
        return rows.filter(r => r.id !== snapshot.id).map(r => ({ table: 'pages', id: r.id, label: untitled(r), icon: r.icon }));
      },
      createSubpage: async (): Promise<MentionTarget> => {
        const child = await createPage({ request_id: newRequestId(), parent_id: snapshot.id, title: '' });
        await invalidatePageLists(queryClient);
        toggle(snapshot.id, true);
        return { table: 'pages', id: child.id, label: '제목 없음', icon: null };
      },
      searchRecords: (q: string): MentionTarget[] =>
        searchRecords(directory.records, q).map(record => ({
          table: record.table,
          id: record.id,
          label: record.title,
          icon: RECORD_KIND[record.table].icon,
          group: RECORD_KIND[record.table].label,
          detail: record.detail,
        })),
      onOpenMention: ({ table, id }: { table: string; id: number }) => {
        if (isRecordTable(table) && directory.resolved.has(table) && !directory.byKey.has(recordKey(table, id))) {
          notify.error('연결된 항목을 찾을 수 없습니다. 삭제되었을 수 있습니다.');
          return;
        }
        const href = recordPath(table, id);
        if (href) router.push(href);
      },
    }),
    [snapshot.id, queryClient, router, toggle, directory],
  );

  // Ctrl/Cmd+S: save now instead of waiting for the pause.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        save.flush();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save]);

  return (
    <div className='min-h-full'>
      <header className='sticky top-0 z-10 flex h-11 items-center gap-2 bg-background/90 px-3 backdrop-blur md:px-4'>
        <nav aria-label='페이지 위치' className='flex min-w-0 flex-1 items-center gap-0.5 text-ui text-muted-foreground'>
          {crumbs.map(c => (
            <span key={c.id} className='flex min-w-0 items-center gap-0.5'>
              <Link
                href={pageHref(c.id)}
                className='flex min-w-0 items-center gap-1 truncate rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground'>
                <PageIcon page={c} />
                <span className='truncate'>{untitled(c)}</span>
              </Link>
              <ChevronRight className='size-3.5 shrink-0 text-faint' aria-hidden />
            </span>
          ))}
          <span className='flex min-w-0 items-center gap-1 truncate px-1.5 text-foreground'>
            <PageIcon page={page} />
            <span className='truncate'>{untitled(page)}</span>
          </span>
        </nav>
        {live.sharing_enabled && (
          <Badge variant='accent' title='노트 검색을 켠 상담 질문에서 근거로 쓸 수 있습니다'>
            상담 공유
          </Badge>
        )}
        <SaveIndicator status={save.status} updatedAt={live.updated_at} onRetry={save.retry} />
        <Button
          variant='ghost'
          size='icon-sm'
          aria-label={page.favorited_at ? '즐겨찾기에서 빼기' : '즐겨찾기에 추가'}
          aria-pressed={!!page.favorited_at}
          disabled={trashed}
          onClick={() => void actions.favorite(page, !page.favorited_at)}>
          <Star className={cn(page.favorited_at && 'fill-warning text-warning')} />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant='ghost' size='icon-sm' aria-label='페이지 메뉴'>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='end' className='w-56'>
            <DropdownMenuItem
              onSelect={() => {
                void navigator.clipboard
                  .writeText(`${window.location.origin}${pageHref(page.id)}`)
                  .then(() => notify.success('링크를 복사했습니다.'));
              }}>
              <Link2 />
              링크 복사
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={trashed}
              onSelect={async () => {
                if (!(await saveFirst())) return;
                const copy = await actions.duplicate(page);
                if (copy) router.push(pageHref(copy.id));
              }}>
              <Copy />
              복제
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setHistoryOpen(true)}>
              <History />
              수정 기록
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={async () => {
                if (!(await saveFirst())) return;
                const link = document.createElement('a');
                link.href = exportUrl(page.id);
                link.download = '';
                link.click();
              }}>
              <Download />
              마크다운으로 내보내기
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <div className='px-2 py-1 text-xs text-faint'>
              마지막 수정 {dateTime(live.updated_at)}
              <br />
              만든 날 {dateTime(live.created_at)}
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className='text-destructive'
              disabled={trashed}
              onSelect={async () => {
                save.flush();
                if (await actions.trash(page)) await invalidatePage(queryClient, page.id);
              }}>
              <Trash2 />
              휴지통으로 이동
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      {trashed && (
        <div className='flex flex-wrap items-center justify-center gap-2 bg-destructive px-4 py-2 text-ui text-destructive-foreground'>
          <span>이 페이지는 휴지통에 있습니다.</span>
          <Button
            size='sm'
            className='border-destructive-foreground/40 bg-transparent text-destructive-foreground hover:bg-white/10'
            onClick={() => void restoreFromTrash()}>
            <RotateCcw />
            복원
          </Button>
          <Button
            size='sm'
            className='border-destructive-foreground/40 bg-transparent text-destructive-foreground hover:bg-white/10'
            onClick={() => void purge()}>
            영구 삭제
          </Button>
        </div>
      )}
      {save.status === 'conflict' && (
        <div
          role='alert'
          className='mx-auto mt-3 flex max-w-[760px] flex-wrap items-center gap-2 rounded-md border border-warning/40 bg-warning-soft px-4 py-2.5 text-ui'>
          <AlertTriangle className='size-4 text-warning' aria-hidden />
          <span className='flex-1'>다른 곳에서 이 페이지가 수정되었습니다. 이 화면의 최근 변경은 저장되지 않았습니다.</span>
          <Button size='sm' onClick={() => void copyMine()}>
            내 내용 복사
          </Button>
          <Button size='sm' variant='primary' onClick={() => void reload()}>
            최신 내용 불러오기
          </Button>
        </div>
      )}
      {save.status === 'error' && (
        <div
          role='alert'
          className='mx-auto mt-3 flex max-w-[760px] flex-wrap items-center gap-2 rounded-md border border-destructive/40 bg-destructive-soft px-4 py-2.5 text-ui'>
          <AlertTriangle className='size-4 text-destructive' aria-hidden />
          <span className='flex-1'>저장하지 못했습니다. {save.errorText}</span>
          <Button size='sm' onClick={() => void copyMine()}>
            내 내용 복사
          </Button>
          <Button size='sm' variant='primary' onClick={save.retry}>
            다시 시도
          </Button>
        </div>
      )}

      <article className='mx-auto max-w-[760px] px-6 pb-40 pt-10 md:px-14 md:pt-16'>
        <div className='group/title'>
          {page.icon ? (
            <EmojiPicker value={page.icon} onChange={icon => change({ icon })}>
              <button
                type='button'
                disabled={trashed}
                aria-label='아이콘 바꾸기'
                className='mb-2 rounded-lg p-1 text-[64px] leading-none hover:bg-muted'>
                {page.icon}
              </button>
            </EmojiPicker>
          ) : (
            !trashed && (
              <div className='mb-1 flex h-7 gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/title:opacity-100'>
                <EmojiPicker value={null} onChange={icon => change({ icon })}>
                  <button
                    type='button'
                    className='inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-ui text-faint hover:bg-muted hover:text-muted-foreground'>
                    <SmilePlus className='size-4' aria-hidden />
                    아이콘 추가
                  </button>
                </EmojiPicker>
              </div>
            )
          )}
          <TitleInput
            value={title}
            disabled={trashed}
            placeholder={page.kind === 'journal' ? '일기' : '제목 없음'}
            onChange={value => {
              setTitle(value);
              save.edit({ title: value }, 600);
            }}
            onEnter={focusEditor}
          />
        </div>
        <PageProperties page={page} disabled={trashed} onChange={fields => change(fields)} />
        <NoteEditor
          initialContent={initialContent}
          editable={!trashed}
          autoFocus={!snapshot.title && !trashed}
          className={cn(!trashed && '-mx-3 md:-ml-[3.75rem] md:-mr-5')}
          mentionLabels={mentionLabels}
          mentionIcons={mentionIcons}
          mentionDetails={directory.details}
          resolvedTables={directory.resolved}
          onChange={doc => {
            latestDoc.current = doc;
            const signature = contentSignature(doc);
            if (signature === lastSignature.current) return;
            lastSignature.current = signature;
            save.edit({ content: doc as PageFields['content'] }, 800);
          }}
          {...editorProps}
        />
        {children.length > 0 && <SubPages pages={children} />}
        <Backlinks pageId={page.id} />
      </article>

      <RevisionSheet
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        pageId={page.id}
        currentVersion={save.currentVersion}
        canRestore={() => save.status === 'saved'}
        onRestored={async restored => {
          queryClient.setQueryData(getGetPageQueryKey(restored.id), restored);
          await invalidatePageLists(queryClient);
          await reload();
        }}
      />
    </div>
  );
}

function TitleInput({
  value,
  onChange,
  onEnter,
  placeholder,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  onEnter: () => void;
  placeholder: string;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      maxLength={200}
      disabled={disabled}
      aria-label='페이지 제목'
      placeholder={placeholder}
      onChange={e => onChange(e.target.value.replace(/\n/g, ' '))}
      onKeyDown={e => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          onEnter();
        }
      }}
      className='mb-3 block w-full resize-none overflow-hidden bg-transparent text-[32px] font-bold leading-tight tracking-tight placeholder:text-foreground/20 focus-visible:outline-none disabled:cursor-default md:text-[40px]'
    />
  );
}

function SaveIndicator({ status, updatedAt, onRetry }: { status: string; updatedAt: string; onRetry: () => void }) {
  const label: Record<string, string> = {
    saved: '저장됨',
    pending: '편집 중',
    saving: '저장 중…',
    retrying: '다시 연결 중…',
    error: '저장 안 됨',
    conflict: '충돌',
  };
  return (
    <span
      role='status'
      title={status === 'saved' ? `${relative(updatedAt)} 저장` : undefined}
      className={cn(
        'hidden items-center gap-1 text-xs sm:inline-flex',
        status === 'error' || status === 'conflict' ? 'text-destructive' : 'text-faint',
      )}>
      {status === 'retrying' && <Clock className='size-3' aria-hidden />}
      {label[status] ?? status}
      {status === 'error' && (
        <button type='button' className='underline' onClick={onRetry}>
          다시 시도
        </button>
      )}
    </span>
  );
}

function SubPages({ pages }: { pages: PageSummary[] }) {
  return (
    <section className='mt-10'>
      <h2 className='mb-1 text-xs font-medium text-muted-foreground'>하위 페이지</h2>
      <ul>
        {pages.map(child => (
          <li key={child.id}>
            <Link href={pageHref(child.id)} className='flex items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-muted'>
              <PageIcon page={child} />
              <span className='truncate border-b border-foreground/20'>{untitled(child)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Backlinks({ pageId }: { pageId: number }) {
  const backlinks = useListPageBacklinks(pageId);
  const [open, setOpen] = useState(false);
  const rows = backlinks.data ?? [];
  if (!rows.length) return null;
  return (
    <section className='mt-10 border-t pt-3'>
      <button
        type='button'
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        className='flex items-center gap-1 rounded px-1 text-xs font-medium text-muted-foreground hover:bg-muted'>
        <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} aria-hidden />이 페이지를 언급한 곳 {rows.length}
      </button>
      {open && (
        <ul className='mt-1'>
          {rows.map(row => (
            <li key={row.page.id}>
              <Link href={pageHref(row.page.id)} className='block rounded-md px-2 py-1.5 hover:bg-muted'>
                <span className='flex items-center gap-1.5 text-sm'>
                  <PageIcon page={row.page} />
                  {untitled(row.page)}
                </span>
                {row.context && <span className='mt-0.5 block truncate pl-6 text-xs text-muted-foreground'>{row.context}</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
