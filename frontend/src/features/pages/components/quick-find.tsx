'use client';

import { type KeyboardEvent, useEffect, useId, useMemo, useState } from 'react';

import { keepPreviousData } from '@tanstack/react-query';
import { CornerDownLeft, Plus, Search } from 'lucide-react';
import { useRouter } from 'next/navigation';

import { useGetPageTree, useListPages } from '@/api-client/generated/pages/pages';
import { type PageSearchItem } from '@/api-client/model';
import { errorMessage } from '@/api-client/api-error';
import { Skeleton } from '@/components/skeleton';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { relative } from '@/lib/utils/format';
import { useDebouncedValue } from '@/lib/utils/use-debounced-value';

import { KIND_LABEL, pageHref, untitled } from '../api';
import { useNewPage } from '../hooks/use-new-page';
import { ancestors } from '../tree';
import { highlightParts } from '../views';
import { PageIcon } from './page-icon';

const RECENT = 8;
const RESULTS = 20;

type Item = { type: 'page'; page: PageSearchItem } | { type: 'create'; title: string };

/** Notion-style quick find: recent pages with no query, title and body search while typing, Enter to open. */
export function QuickFind({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className='top-[12vh] flex max-h-[min(560px,76vh)] w-[min(620px,calc(100%-32px))] flex-col overflow-hidden p-0'>
        <DialogTitle className='sr-only'>페이지 검색</DialogTitle>
        {/* Mounted only while open, so every opening starts from an empty query. */}
        {open && <QuickFindBody close={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function QuickFindBody({ close }: { close: () => void }) {
  const router = useRouter();
  const newPage = useNewPage();
  const listboxId = useId();
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const typed = text.trim();
  const term = useDebouncedValue(typed, 200);
  const recent = useListPages({ limit: RECENT }, { query: { enabled: !term } });
  const search = useListPages({ q: term, limit: RESULTS }, { query: { enabled: !!term, placeholderData: keepPreviousData } });
  const tree = useGetPageTree();
  const results = term ? search : recent;
  const pages = useMemo(() => results.data ?? [], [results.data]);

  const items: Item[] = useMemo(
    () => [...pages.map(page => ({ type: 'page' as const, page })), ...(typed ? [{ type: 'create' as const, title: typed }] : [])],
    [pages, typed],
  );
  const activeIndex = Math.min(active, items.length - 1);
  const optionId = (index: number) => `${listboxId}-option-${index}`;

  useEffect(() => {
    if (activeIndex >= 0) document.getElementById(`${listboxId}-option-${activeIndex}`)?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, listboxId]);

  const choose = (item: Item | undefined) => {
    if (!item) return;
    close();
    if (item.type === 'page') router.push(pageHref(item.page.id));
    else void newPage({ title: item.title });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Korean input composes syllables; Enter while composing only commits the syllable.
    if (event.nativeEvent.isComposing || !items.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((activeIndex + step + items.length) % items.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(items[activeIndex]);
    }
  };

  const breadcrumb = (page: PageSearchItem) => {
    const parents = tree.data ? ancestors(tree.data, page.id).slice(0, -1) : [];
    const kind = KIND_LABEL[page.kind] ?? page.kind;
    return parents.length ? `${kind} · ${parents.map(untitled).join(' / ')}` : kind;
  };

  const searching = !!typed && (typed !== term || search.isFetching);

  return (
    <>
      <div className='flex items-center gap-2 border-b px-4 pr-12'>
        <Search aria-hidden className='size-4 shrink-0 text-faint' />
        <input
          autoFocus
          value={text}
          onChange={e => {
            setText(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          placeholder='페이지 검색…'
          role='combobox'
          aria-expanded
          aria-controls={listboxId}
          aria-autocomplete='list'
          aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
          aria-label='페이지 검색'
          className='h-12 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-faint'
        />
        {searching && <span className='shrink-0 text-xs text-faint'>찾는 중…</span>}
      </div>

      <div className='min-h-0 flex-1 overflow-y-auto p-1.5'>
        <p className='px-2.5 pb-1 pt-1.5 text-xs font-medium text-faint'>{term ? '검색 결과' : '최근 수정한 페이지'}</p>
        {results.error && !results.data ? (
          <div className='flex items-center gap-2 px-2.5 py-2 text-ui text-destructive'>
            <span className='flex-1'>검색 실패 · {errorMessage(results.error)}</span>
            <button type='button' onClick={() => void results.refetch()} className='rounded px-2 py-1 text-xs hover:bg-muted'>
              다시 시도
            </button>
          </div>
        ) : results.isPending && (term || !typed) ? (
          <div role='status' className='flex flex-col gap-1.5 px-2.5 py-1'>
            <span className='sr-only'>불러오는 중</span>
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className='h-8' />
            ))}
          </div>
        ) : (
          !pages.length &&
          !searching && (
            <p className='px-2.5 py-3 text-ui text-muted-foreground'>
              {term ? `‘${term}’와 일치하는 페이지가 없습니다.` : '아직 페이지가 없습니다.'}
            </p>
          )
        )}

        <ul id={listboxId} role='listbox' aria-label='검색 결과' className='flex flex-col'>
          {items.map((item, index) => {
            const selected = index === activeIndex;
            return (
              <li
                key={item.type === 'page' ? item.page.id : 'create'}
                id={optionId(index)}
                role='option'
                aria-selected={selected}
                onMouseMove={() => active !== index && setActive(index)}
                onMouseDown={e => e.preventDefault()}
                onClick={() => choose(item)}
                className={cn(
                  'flex cursor-pointer items-start gap-2.5 rounded-md px-2.5 py-2',
                  selected && 'bg-muted',
                  item.type === 'create' && 'mt-1 border-t pt-2.5',
                )}>
                {item.type === 'page' ? (
                  <>
                    <PageIcon page={item.page} className='mt-0.5 text-base' />
                    <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
                      <span className='flex items-baseline gap-2'>
                        <span className='truncate text-sm font-medium'>
                          <Highlight text={untitled(item.page)} term={term} />
                        </span>
                        <span className='shrink-0 text-xs text-faint'>{relative(item.page.updated_at)}</span>
                      </span>
                      <span className='truncate text-xs text-faint'>{breadcrumb(item.page)}</span>
                      {item.page.snippet && (
                        <span className='line-clamp-2 text-xs text-muted-foreground'>
                          <Highlight text={item.page.snippet} term={term} />
                        </span>
                      )}
                    </span>
                  </>
                ) : (
                  <>
                    <Plus aria-hidden className='mt-0.5 size-4 text-faint' />
                    <span className='min-w-0 flex-1 truncate text-sm'>‘{item.title}’ 새 페이지 만들기</span>
                  </>
                )}
                {selected && <CornerDownLeft aria-hidden className='mt-1 size-3.5 shrink-0 text-faint' />}
              </li>
            );
          })}
        </ul>
      </div>

      <div className='flex items-center gap-3 border-t px-4 py-2 text-xs text-faint' aria-hidden>
        <span>↑↓ 이동</span>
        <span>Enter 열기</span>
        <span>Esc 닫기</span>
      </div>
    </>
  );
}

function Highlight({ text, term }: { text: string; term: string }) {
  return highlightParts(text, term).map((part, i) =>
    part.match ? (
      <mark key={i} className='rounded-sm bg-warning-soft px-px text-foreground'>
        {part.text}
      </mark>
    ) : (
      <span key={i}>{part.text}</span>
    ),
  );
}
