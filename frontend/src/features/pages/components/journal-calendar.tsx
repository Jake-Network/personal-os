'use client';

import { type KeyboardEvent, useMemo, useRef, useState } from 'react';

import { keepPreviousData, useQueryClient } from '@tanstack/react-query';
import { BookOpen, ChevronLeft, ChevronRight, PenLine } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { ApiError } from '@/api-client/api-error';
import { openJournal, useListPages } from '@/api-client/generated/pages/pages';
import { monthMatrix, shiftMonth } from '@/components/calendar/calendar-utils';
import { EmptyState } from '@/components/empty-state';
import { notify } from '@/components/notify';
import { listRowClassName, PageHeader, Section } from '@/components/page-container';
import { QueryStatus } from '@/components/query-status';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { dayLabel, monthLabel, relative } from '@/lib/utils/format';
import { addDays, todayKey } from '@/lib/utils/zoned';

import { invalidatePageLists, pageErrorMessage, pageHref } from '../api';
import { gridRange, journalsByDay, journalTitle } from '../views';
import { PageIcon } from './page-icon';

// Monday-first, like the shared calendar (monthMatrix).
const WEEKDAYS = ['월', '화', '수', '목', '금', '토', '일'];
const RECENT = 10;
const ARROW_DAYS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

/** Opens (or creates) the journal of a day and goes there. A journal in the trash has to be restored first. */
function useOpenJournal() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [opening, setOpening] = useState<string | null>(null);
  const open = async (day: string | null) => {
    if (opening) return;
    setOpening(day ?? 'today');
    try {
      const { page, created } = await openJournal(day ? { record_date: day } : {});
      if (created) await invalidatePageLists(queryClient);
      router.push(pageHref(page.id));
    } catch (error) {
      if (error instanceof ApiError && error.code === 'journal_exists' && error.extra?.trashed) {
        notify.error(`${day ? dayLabel(day) : '오늘'} 일기가 휴지통에 있습니다. 휴지통에서 복원하면 다시 열 수 있습니다.`);
      } else {
        notify.error(pageErrorMessage(error));
      }
    } finally {
      setOpening(null);
    }
  };
  return { open, opening };
}

/** The journal: a month of days to open or start, and the journals edited most recently. */
export function JournalCalendar() {
  const today = todayKey();
  const [anchor, setAnchor] = useState(() => shiftMonth(today, 0));
  const { open, opening } = useOpenJournal();
  const weeks = useMemo(() => monthMatrix(anchor), [anchor]);
  const month = useListPages({ kind: 'journal', ...gridRange(weeks), limit: 200 }, { query: { placeholderData: keepPreviousData } });
  const recent = useListPages({ kind: 'journal', limit: RECENT });
  const byDay = useMemo(() => journalsByDay(month.data ?? []), [month.data]);
  const inMonth = (day: string) => day.slice(0, 7) === anchor.slice(0, 7);
  const monthCount = [...byDay.keys()].filter(inMonth).length;
  const gridRef = useRef<HTMLDivElement>(null);

  // Arrow keys move between days; leaving the visible grid turns the month.
  const onGridKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta = ARROW_DAYS[event.key];
    const day = (event.target as HTMLElement).dataset.day;
    if (!delta || !day) return;
    event.preventDefault();
    const target = addDays(day, delta);
    const cell = gridRef.current?.querySelector<HTMLButtonElement>(`[data-day="${target}"]`);
    if (cell) cell.focus();
    else {
      setAnchor(shiftMonth(target, 0));
      requestAnimationFrame(() => gridRef.current?.querySelector<HTMLButtonElement>(`[data-day="${target}"]`)?.focus());
    }
  };

  return (
    <div className='mx-auto max-w-[960px] px-6 py-8'>
      <PageHeader
        title='일기'
        description='하루에 한 편씩, 날짜를 눌러 쓰거나 다시 읽습니다.'
        actions={
          <Button variant='primary' onClick={() => void open(null)} disabled={opening !== null}>
            <PenLine aria-hidden />
            {opening === 'today' ? '여는 중…' : '오늘 일기 쓰기'}
          </Button>
        }
      />

      <Section
        title={monthLabel(anchor)}
        count={month.data ? monthCount : undefined}
        actions={
          <>
            <Button variant='ghost' size='icon-sm' aria-label='이전 달' onClick={() => setAnchor(a => shiftMonth(a, -1))}>
              <ChevronLeft aria-hidden />
            </Button>
            <Button size='sm' onClick={() => setAnchor(shiftMonth(today, 0))} disabled={inMonth(today)}>
              오늘
            </Button>
            <Button variant='ghost' size='icon-sm' aria-label='다음 달' onClick={() => setAnchor(a => shiftMonth(a, 1))}>
              <ChevronRight aria-hidden />
            </Button>
          </>
        }>
        {month.error && !month.data ? (
          <QueryStatus pending={false} error={month.error} retry={month.refetch} label='이번 달 일기' />
        ) : (
          <div
            ref={gridRef}
            onKeyDown={onGridKey}
            aria-busy={month.isFetching}
            className={cn('pt-1 transition-opacity', month.isPlaceholderData && 'opacity-60')}>
            <div className='grid grid-cols-7 pb-1' aria-hidden>
              {WEEKDAYS.map((w, i) => (
                <div key={w} className={cn('px-2 text-xs font-medium text-faint', i === 5 && 'text-info', i === 6 && 'text-destructive/80')}>
                  {w}
                </div>
              ))}
            </div>
            <div className='grid grid-cols-7 overflow-hidden rounded-lg border'>
              {weeks.flat().map((day, i) => {
                const journal = byDay.get(day);
                const title = journal ? journalTitle(journal) : null;
                const isToday = day === today;
                const outside = !inMonth(day);
                return (
                  <button
                    key={day}
                    type='button'
                    data-day={day}
                    tabIndex={day === (inMonth(today) ? today : anchor) ? 0 : -1}
                    onClick={() => void open(day)}
                    disabled={opening !== null}
                    aria-current={isToday ? 'date' : undefined}
                    aria-label={`${dayLabel(day)}${journal ? ` 일기${title ? ` "${title}"` : ''} 열기` : ' 일기 쓰기'}`}
                    className={cn(
                      'group relative flex min-h-[84px] flex-col items-start gap-1 border-border p-1.5 text-left transition-colors hover:bg-muted focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-wait',
                      i % 7 !== 6 && 'border-r',
                      i < 35 && 'border-b',
                      outside && 'bg-muted/30',
                    )}>
                    <span
                      className={cn(
                        'inline-flex size-6 items-center justify-center rounded-full text-xs tabular-nums',
                        outside ? 'text-faint' : 'text-foreground',
                        isToday && 'bg-primary font-semibold text-primary-foreground',
                      )}>
                      {Number(day.slice(8))}
                    </span>
                    {journal ? (
                      <span className='flex w-full min-w-0 items-center gap-1 rounded bg-accent px-1 py-0.5 text-xs text-accent-foreground'>
                        <PageIcon page={journal} />
                        <span className='truncate'>{title ?? '일기'}</span>
                      </span>
                    ) : (
                      <span className='hidden px-1 text-xs text-faint group-hover:inline group-focus-visible:inline'>+ 쓰기</span>
                    )}
                    {opening === day && <span className='absolute right-1.5 top-1.5 text-xs text-faint'>여는 중…</span>}
                  </button>
                );
              })}
            </div>
            {month.data?.length === 200 && <p className='mt-2 text-xs text-warning'>이 기간의 일기가 많아 일부만 표시했습니다.</p>}
          </div>
        )}
      </Section>

      <Section title='최근 일기'>
        {!recent.data ? (
          <QueryStatus pending={recent.isPending} error={recent.error} retry={recent.refetch} label='최근 일기' rows={3} />
        ) : recent.data.length === 0 ? (
          <EmptyState
            icon={BookOpen}
            title='아직 쓴 일기가 없습니다'
            action={
              <Button size='sm' variant='primary' onClick={() => void open(null)} disabled={opening !== null}>
                <PenLine aria-hidden />
                오늘 일기 쓰기
              </Button>
            }
          />
        ) : (
          <ul className='flex flex-col'>
            {recent.data.map(page => {
              const title = journalTitle(page);
              return (
                <li key={page.id}>
                  <Link href={pageHref(page.id)} className={cn(listRowClassName, 'items-center gap-3')}>
                    <PageIcon page={page} className='text-base' />
                    <span className='w-28 shrink-0 font-medium'>{page.record_date ? dayLabel(page.record_date) : '날짜 없음'}</span>
                    <span className='min-w-0 flex-1 truncate text-muted-foreground'>{title ?? ''}</span>
                    <span className='shrink-0 text-xs text-faint'>{relative(page.updated_at)} 수정</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </div>
  );
}
