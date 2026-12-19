'use client';

import { useMemo, useState } from 'react';

import Link from 'next/link';

import { CalendarCheck2 } from 'lucide-react';

import { type PageSummary } from '@/api-client/model';
import { Section } from '@/components/page-container';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import { KIND_LABEL, pageHref, STATUS_LABEL, untitled } from '../api';
import { useNewPage } from '../hooks/use-new-page';
import { type RecordDirectory, useRecordDirectory } from '../hooks/use-record-directory';
import { RECORD_KIND, recordKey, type RecordTable } from '../record-links';
import { PAGE_TEMPLATES } from '../templates';
import { reviewQueue } from '../views';
import { PageIcon } from './page-icon';

const SHOWN = 6;
const LINKS: [keyof PageSummary, RecordTable][] = [
  ['goal_id', 'goals'],
  ['project_id', 'career_records'],
  ['application_id', 'job_applications'],
  ['decision_id', 'decision_journal'],
];

/** The records a page is linked to by property, as their current title and state. */
function LinkedRecords({ page, directory }: { page: PageSummary; directory: RecordDirectory }) {
  const linked = LINKS.flatMap(([field, table]) => {
    const id = page[field];
    return typeof id === 'number' ? [{ table, id }] : [];
  });
  if (!linked.length) return null;
  return (
    <span className='flex flex-wrap gap-x-3 gap-y-0.5 pl-6 text-xs text-muted-foreground'>
      {linked.map(({ table, id }) => {
        const record = directory.byKey.get(recordKey(table, id));
        const kind = RECORD_KIND[table].label;
        if (record) {
          return (
            <span key={table}>
              {kind} · {record.title}
              {record.detail && <span className='text-faint'> ({record.detail})</span>}
            </span>
          );
        }
        const gone = directory.resolved.has(table);
        return (
          <span key={table} className={cn(gone && 'text-warning')}>
            {kind} · {gone ? '연결된 항목을 찾을 수 없음' : directory.failed.includes(table) ? '불러오지 못함' : '불러오는 중'}
          </span>
        );
      })}
    </span>
  );
}

/** Phase 3 review: the pages still being followed, longest untouched first, with their linked goals and projects. */
export function ReviewQueue({ pages }: { pages: PageSummary[] }) {
  // Days since the last edit are counted from when the list was opened, not re-rendered every tick.
  const [now] = useState(() => Date.now());
  const queue = useMemo(() => reviewQueue(pages, now), [pages, now]);
  const directory = useRecordDirectory(queue.length > 0);
  const newPage = useNewPage();
  const [showAll, setShowAll] = useState(false);
  const [creating, setCreating] = useState(false);
  const weekly = PAGE_TEMPLATES.find(t => t.id === 'weekly-review');
  if (!queue.length) return null;
  const stale = queue.filter(item => item.stale).length;
  const shown = showAll ? queue : queue.slice(0, SHOWN);

  return (
    <Section
      title='점검할 기록'
      count={queue.length}
      actions={
        weekly && (
          <Button
            size='sm'
            disabled={creating}
            aria-busy={creating}
            onClick={async () => {
              setCreating(true);
              try {
                await newPage({ template: weekly });
              } finally {
                setCreating(false);
              }
            }}>
            <CalendarCheck2 aria-hidden />
            {creating ? '만드는 중…' : '주간 회고 쓰기'}
          </Button>
        )
      }>
      {stale > 0 && <p className='pb-1 text-xs text-warning'>진행 중이거나 보류한 채 2주 넘게 손대지 않은 기록이 {stale}개 있습니다.</p>}
      <ul className='flex flex-col'>
        {shown.map(({ page, idleDays, stale: isStale }) => (
          <li key={page.id}>
            <Link href={pageHref(page.id)} className='flex flex-col gap-0.5 rounded-md px-1.5 py-1.5 hover:bg-muted'>
              <span className='flex min-w-0 items-center gap-2 text-sm'>
                <PageIcon page={page} />
                <span className='min-w-0 flex-1 truncate font-medium'>{untitled(page)}</span>
                {page.status && <StatusBadge value={page.status} label={STATUS_LABEL[page.status]} />}
                <span className='hidden w-20 shrink-0 text-xs text-muted-foreground sm:inline'>{KIND_LABEL[page.kind] ?? page.kind}</span>
                <span className={cn('w-24 shrink-0 text-right text-xs tabular-nums', isStale ? 'text-warning' : 'text-faint')}>
                  {idleDays === 0 ? '오늘 수정' : `${idleDays}일째 그대로`}
                </span>
              </span>
              <LinkedRecords page={page} directory={directory} />
            </Link>
          </li>
        ))}
      </ul>
      {queue.length > SHOWN && (
        <Button size='sm' variant='ghost' className='mt-1' aria-expanded={showAll} onClick={() => setShowAll(v => !v)}>
          {showAll ? '접기' : `${queue.length - SHOWN}개 더 보기`}
        </Button>
      )}
    </Section>
  );
}
