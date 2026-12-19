'use client';

import { type ReactNode, useRef, useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';

import { BookOpen, CalendarDays, FileUp, LayoutGrid, Plus, RotateCcw, Search, SquarePen, Trash2, X } from 'lucide-react';

import { ApiError } from '@/api-client/api-error';
import { createPage, openJournal, purgePage, restorePage, useListTrashedPages } from '@/api-client/generated/pages/pages';
import { type PageCreateContent } from '@/api-client/model';
import { useConfirmChoice } from '@/components/confirm-dialog';
import { notify } from '@/components/notify';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { relative } from '@/lib/utils/format';
import { cn } from '@/lib/utils';

import { invalidatePageLists, newRequestId, pageErrorMessage, pageHref, PURGE_CONFIRM, untitled } from '../api';
import { markdownToPage } from '../import-markdown';
import { useNewPage } from '../hooks/use-new-page';
import { useWorkspace } from './notes-workspace';
import { PageIcon } from './page-icon';
import { DRAG_TYPE, PageTree } from './page-tree';

function SideItem({
  icon,
  children,
  href,
  onClick,
  active,
  hint,
}: {
  icon: ReactNode;
  children: ReactNode;
  href?: string;
  onClick?: () => void;
  active?: boolean;
  hint?: string;
}) {
  const className = cn(
    'flex h-[30px] w-full items-center gap-2 rounded-md px-2 text-left text-ui text-foreground/75 hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
    active && 'bg-foreground/[0.08] font-medium text-foreground',
  );
  const body = (
    <>
      <span className='inline-flex w-5 justify-center text-muted-foreground [&_svg]:size-4'>{icon}</span>
      <span className='flex-1 truncate'>{children}</span>
      {hint && <kbd className='text-[11px] text-faint'>{hint}</kbd>}
    </>
  );
  return href ? (
    <Link href={href} className={className} aria-current={active ? 'page' : undefined}>
      {body}
    </Link>
  ) : (
    <button type='button' onClick={onClick} className={className}>
      {body}
    </button>
  );
}

function SectionLabel({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className='group mt-4 flex h-7 items-center px-2 text-xs font-medium text-muted-foreground'>
      <span className='flex-1'>{children}</span>
      {action}
    </div>
  );
}

export function PageSidebar() {
  const { pages, currentId, openQuickFind } = useWorkspace();
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const newPage = useNewPage();
  const fileInput = useRef<HTMLInputElement>(null);
  const [rootDrop, setRootDrop] = useState(false);
  const favorites = pages.filter(p => p.favorited_at).sort((a, b) => (a.favorited_at! < b.favorited_at! ? -1 : 1));
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

  const openToday = async () => {
    try {
      const { page } = await openJournal({});
      await invalidatePageLists(queryClient);
      router.push(pageHref(page.id));
    } catch (error) {
      if (error instanceof ApiError && error.code === 'journal_exists' && error.extra?.trashed)
        notify.error('오늘 일기가 휴지통에 있습니다. 휴지통에서 복원하세요.');
      else notify.error(pageErrorMessage(error));
    }
  };

  const importFile = async (file: File) => {
    try {
      const { title, content } = markdownToPage(await file.text(), file.name);
      const page = await createPage({ request_id: newRequestId(), title, content: content as PageCreateContent });
      await invalidatePageLists(queryClient);
      router.push(pageHref(page.id));
      notify.success('마크다운을 새 페이지로 가져왔습니다.');
    } catch (error) {
      notify.error(error instanceof ApiError ? pageErrorMessage(error) : '마크다운을 읽지 못했습니다.');
    }
  };

  return (
    <nav aria-label='노트' className='flex h-full flex-col overflow-y-auto px-2 py-3'>
      <SideItem icon={<Search />} onClick={openQuickFind} hint={isMac ? '⌘K' : 'Ctrl K'}>
        검색
      </SideItem>
      <SideItem icon={<SquarePen />} onClick={() => void openToday()}>
        오늘 일기
      </SideItem>
      <SideItem icon={<LayoutGrid />} href='/reflect/notes' active={pathname === '/reflect/notes'}>
        모든 페이지
      </SideItem>
      <SideItem icon={<CalendarDays />} href='/reflect/notes/journal' active={pathname === '/reflect/notes/journal'}>
        일기 달력
      </SideItem>

      {favorites.length > 0 && (
        <>
          <SectionLabel>즐겨찾기</SectionLabel>
          {favorites.map(page => (
            <SideItem key={page.id} icon={<PageIcon page={page} />} href={pageHref(page.id)} active={currentId === page.id}>
              {untitled(page)}
            </SideItem>
          ))}
        </>
      )}

      <div
        onDragOver={event => {
          if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
          event.preventDefault();
          setRootDrop(true);
        }}
        onDragLeave={() => setRootDrop(false)}
        onDrop={async event => {
          event.preventDefault();
          setRootDrop(false);
          const dragged = pages.find(p => p.id === Number(event.dataTransfer.getData(DRAG_TYPE)));
          if (!dragged || dragged.parent_id === null) return;
          const { movePage } = await import('@/api-client/generated/pages/pages');
          try {
            await movePage(dragged.id, {
              request_id: newRequestId(),
              expected_version: dragged.version,
              parent_id: null,
              index: pages.filter(p => p.parent_id === null).length,
            });
          } catch (error) {
            notify.error(pageErrorMessage(error));
          } finally {
            await invalidatePageLists(queryClient);
          }
        }}>
        <SectionLabel
          action={
            <button
              type='button'
              aria-label='페이지 목록에 새 페이지 추가'
              onClick={() => void newPage()}
              className='inline-flex size-6 items-center justify-center rounded text-muted-foreground opacity-0 hover:bg-foreground/10 focus-visible:opacity-100 group-hover:opacity-100'>
              <Plus className='size-4' aria-hidden />
            </button>
          }>
          <span className={cn(rootDrop && 'text-primary')}>페이지</span>
        </SectionLabel>
      </div>
      <PageTree />
      <SideItem icon={<Plus />} onClick={() => void newPage()}>
        새 페이지
      </SideItem>

      <div className='mt-auto pt-4'>
        <SideItem icon={<FileUp />} onClick={() => fileInput.current?.click()}>
          마크다운 가져오기
        </SideItem>
        <input
          ref={fileInput}
          type='file'
          accept='.md,.markdown,.txt,text/markdown,text/plain'
          className='hidden'
          aria-label='마크다운 파일 선택'
          onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void importFile(file);
          }}
        />
        <TrashPopover />
        <SideItem icon={<BookOpen />} href='/reflect'>
          결정 기록·회고로
        </SideItem>
      </div>
    </nav>
  );
}

function TrashPopover() {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const trash = useListTrashedPages({ query: { enabled: open } });
  const queryClient = useQueryClient();
  const confirmChoice = useConfirmChoice();
  const router = useRouter();
  const rows = (trash.data ?? []).filter(p => untitled(p).toLowerCase().includes(filter.trim().toLowerCase()));

  const restore = async (id: number) => {
    try {
      const page = await restorePage(id);
      await invalidatePageLists(queryClient);
      notify.success(`'${untitled(page)}'을(를) 복원했습니다.`);
    } catch (error) {
      notify.error(pageErrorMessage(error));
    }
  };

  const purge = async (id: number, title: string) => {
    const choice = await confirmChoice({
      ...PURGE_CONFIRM,
      description: `'${title}'과(와) 함께 휴지통에 들어간 하위 페이지, 수정 기록, 이미지가 지워지며 되돌릴 수 없습니다. 따로 휴지통에 넣은 하위 페이지는 남습니다. 이 페이지를 근거로 쓴 과거 상담 답변은 다시 전송되지 않습니다.`,
    });
    if (!choice.ok) return;
    try {
      await purgePage(id, { purge_evidence: choice.option });
      await invalidatePageLists(queryClient);
      notify.success('영구 삭제했습니다.');
    } catch (error) {
      notify.error(pageErrorMessage(error));
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type='button'
          className='flex h-[30px] w-full items-center gap-2 rounded-md px-2 text-left text-ui text-foreground/75 hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'>
          <span className='inline-flex w-5 justify-center text-muted-foreground'>
            <Trash2 className='size-4' aria-hidden />
          </span>
          휴지통
        </button>
      </PopoverTrigger>
      <PopoverContent side='right' align='end' className='w-80 p-2'>
        <input
          value={filter}
          onChange={e => setFilter(e.target.value)}
          placeholder='휴지통에서 찾기'
          aria-label='휴지통에서 찾기'
          className='mb-2 h-8 w-full rounded-md border bg-background px-2 text-ui focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
        />
        {trash.isLoading ? (
          <p className='p-2 text-xs text-muted-foreground'>불러오는 중…</p>
        ) : trash.isError ? (
          <p className='p-2 text-xs text-destructive'>휴지통을 불러오지 못했습니다.</p>
        ) : rows.length === 0 ? (
          <p className='p-2 text-xs text-muted-foreground'>휴지통이 비어 있습니다.</p>
        ) : (
          <ul className='max-h-80 overflow-y-auto'>
            {rows.map(page => (
              <li key={page.id} className='group flex items-center gap-1.5 rounded-md px-1.5 py-1 hover:bg-muted'>
                <button
                  type='button'
                  className='flex min-w-0 flex-1 items-center gap-1.5 text-left'
                  onClick={() => {
                    setOpen(false);
                    router.push(pageHref(page.id));
                  }}>
                  <PageIcon page={page} />
                  <span className='min-w-0 flex-1'>
                    <span className='block truncate text-ui'>{untitled(page)}</span>
                    <span className='block text-xs text-faint'>{relative(page.trashed_at)}에 삭제</span>
                  </span>
                </button>
                <button
                  type='button'
                  aria-label={`${untitled(page)} 복원`}
                  onClick={() => void restore(page.id)}
                  className='inline-flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-foreground/10'>
                  <RotateCcw className='size-4' aria-hidden />
                </button>
                <button
                  type='button'
                  aria-label={`${untitled(page)} 영구 삭제`}
                  onClick={() => void purge(page.id, untitled(page))}
                  className='inline-flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-destructive-soft hover:text-destructive'>
                  <X className='size-4' aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
