'use client';

import { useQueryClient } from '@tanstack/react-query';

import { notify } from '@/components/notify';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

import { Card } from '@/components/ui/card';
import { errorMessage } from '@/api-client/api-error';
import { getListMemoriesQueryKey, useConfirmMemory, useRejectMemory, useListMemories } from '@/api-client/generated/memory/memory';
import { getListProposalsQueryKey, useApprove, useReject } from '@/api-client/generated/proposals/proposals';
import { getListTasksQueryKey, getListCalendarEventsQueryKey, getListGoalsQueryKey } from '@/api-client/generated/personal-data/personal-data';
import { getSummaryQueryKey } from '@/api-client/generated/dashboard/dashboard';
import { getGetPageQueryKey, useGetPage } from '@/api-client/generated/pages/pages';
import type { ProposalItem } from '@/api-client/model';
import { ACTION_LABEL, MEMORY_KIND_LABEL } from '@/lib/labels';
import { cn } from '@/lib/utils';

import { invalidatePageLists, untitled } from '@/features/pages/api';
import { enumLabel, fieldLabel } from '@/features/personal-data/consts/resources';

import type { MemoryProposal } from '../types';

type Proposal = Pick<ProposalItem, 'id' | 'action' | 'payload' | 'rationale'> & { status?: string };

/** Where an approved note append lands: a given note, or the journal of the date fixed when it was proposed. */
export function noteAppendTarget(payload: Record<string, unknown>): { page: number } | { date: string } | null {
  if (typeof payload.page_id === 'number') return { page: payload.page_id };
  if (typeof payload.record_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.record_date)) return { date: payload.record_date };
  return null;
}

/** The target of a note append, stated before approval so a late approval cannot surprise. */
export function NoteAppendTarget({ payload }: { payload: Record<string, unknown> }) {
  const target = noteAppendTarget(payload);
  if (!target) return <p className='text-ui text-warning'>추가할 노트나 일기 날짜가 정해지지 않은 제안입니다.</p>;
  return (
    <p className='text-ui'>
      <span className='text-muted-foreground'>대상 · </span>
      {'page' in target ? (
        <>
          <NoteTitle id={target.page} /> 노트에 추가
        </>
      ) : (
        <span className='font-medium tabular-nums'>{target.date} 일기에 추가</span>
      )}
    </p>
  );
}

export function ProposalCard({ proposal }: { proposal: Proposal }) {
  const queryClient = useQueryClient();
  const decided = (message: string) => ({
    mutation: {
      onSuccess: () => {
        notify.success(message);
        return Promise.all(
          [
            getListProposalsQueryKey(),
            getListTasksQueryKey(),
            getListCalendarEventsQueryKey(),
            getListGoalsQueryKey(),
            getSummaryQueryKey(),
            ['advisor-workspace'],
            // An approved note append changed a page (and may have created a journal).
            ...(proposal.action === 'note_append' && typeof proposal.payload.page_id === 'number'
              ? [getGetPageQueryKey(proposal.payload.page_id)]
              : []),
          ]
            .map(queryKey => queryClient.invalidateQueries({ queryKey }))
            .concat(proposal.action === 'note_append' ? [invalidatePageLists(queryClient).then(() => undefined)] : []),
        );
      },
    },
  });
  const approve = useApprove(decided('승인해 반영했습니다'));
  const reject = useReject(decided('거절했습니다'));

  const state = approve.isSuccess ? 'approved' : reject.isSuccess ? 'rejected' : proposal.status !== 'pending' ? proposal.status : undefined;
  const busy = approve.isPending || reject.isPending;
  const error = approve.error ?? reject.error;
  const before =
    proposal.payload._before && typeof proposal.payload._before === 'object' ? (proposal.payload._before as Record<string, unknown>) : {};

  return (
    <Card className='px-3.5 py-3'>
      <div className='flex items-center gap-2'>
        <span className='text-ui font-semibold'>{ACTION_LABEL[proposal.action] ?? '변경'} 제안</span>
        <span className='flex-1' />
        {state === 'approved' && <Badge variant='success'>승인해 반영함</Badge>}
        {state === 'rejected' && <Badge>거절됨</Badge>}
      </div>
      {proposal.action === 'note_append' && (
        <div className='mt-2'>
          <NoteAppendTarget payload={proposal.payload} />
        </div>
      )}
      <dl className='my-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-ui'>
        {Object.entries(proposal.payload)
          .filter(([key]) => !key.startsWith('_') && !(proposal.action === 'note_append' && (key === 'page_id' || key === 'record_date')))
          .map(([k, v]) => (
            <div key={k} className='contents'>
              <dt className='text-muted-foreground'>{fieldLabel(k)}</dt>
              <dd className={cn(k === 'text' && 'whitespace-pre-wrap')}>
                {k in before && <span className='text-muted-foreground'>{enumLabel(before[k])} → </span>}
                {enumLabel(v)}
              </dd>
            </div>
          ))}
      </dl>
      {proposal.rationale && <p className='mb-2.5 text-xs text-muted-foreground'>{proposal.rationale}</p>}
      {error && (
        <Alert variant='destructive' className='mb-2'>
          {errorMessage(error)}
        </Alert>
      )}
      {!state && (
        <div className='flex flex-wrap items-center gap-2'>
          <Button size='sm' variant='primary' disabled={busy} onClick={() => approve.mutate({ proposalId: proposal.id })}>
            {approve.isPending ? '반영하는 중…' : '승인하고 반영'}
          </Button>
          <Button size='sm' variant='ghost' disabled={busy} onClick={() => reject.mutate({ proposalId: proposal.id })}>
            거절
          </Button>
          <span className='text-xs text-faint'>승인하기 전에는 바뀌지 않습니다.</span>
        </div>
      )}
    </Card>
  );
}

/** The note an append targets, by its current title (local display only). */
function NoteTitle({ id }: { id: number }) {
  const page = useGetPage(id);
  if (page.isPending) return <span className='text-faint'>불러오는 중…</span>;
  if (!page.data) return <span className='text-warning'>찾을 수 없는 노트</span>;
  return <span>{untitled(page.data)}</span>;
}

export function MemoryProposalCard({ memory }: { memory: MemoryProposal }) {
  const queryClient = useQueryClient();
  // A memory may be confirmed elsewhere (승인 대기); the mutations below invalidate these lists.
  const queryOptions = { query: { refetchOnWindowFocus: true } };
  const proposed = useListMemories({ status: 'proposed' }, queryOptions);
  const confirmed = useListMemories({ status: 'confirmed' }, queryOptions);
  const rejected = useListMemories({ status: 'rejected' }, queryOptions);
  const current = [...(proposed.data ?? []), ...(confirmed.data ?? []), ...(rejected.data ?? [])].find(item => item.id === memory.id);
  const loading = proposed.isPending || confirmed.isPending || rejected.isPending;
  const loadError = proposed.error ?? confirmed.error ?? rejected.error;
  const options = {
    mutation: {
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: getListMemoriesQueryKey() }),
          queryClient.invalidateQueries({ queryKey: ['advisor-workspace'] }),
          queryClient.invalidateQueries({ predicate: query => String(query.queryKey[0]).startsWith('/api/advisor/conversations') }),
        ]),
      onError: notify.error,
    },
  };
  const confirmMemory = useConfirmMemory(options);
  const rejectMemory = useRejectMemory(options);

  const state = confirmMemory.isSuccess
    ? 'confirmed'
    : rejectMemory.isSuccess
      ? 'rejected'
      : loading
        ? 'loading'
        : loadError
          ? 'unavailable'
          : current
            ? current.status === 'proposed'
              ? undefined
              : current.status
            : 'deleted';
  const busy = confirmMemory.isPending || rejectMemory.isPending;

  return (
    <Card className='px-3.5 py-3'>
      <div className='flex items-center gap-2'>
        <span className='text-ui font-semibold'>기억해 둘까요?</span>
        <Badge>{MEMORY_KIND_LABEL[memory.kind] ?? '기억'}</Badge>
        <span className='flex-1' />
        {state === 'confirmed' && <Badge variant='success'>저장됨</Badge>}
        {state === 'rejected' && <Badge>저장 안 함</Badge>}
        {state === 'deleted' && <Badge>삭제됨</Badge>}
      </div>
      <p className='my-2 text-ui'>{state === 'deleted' ? '이 기억 후보는 삭제되었습니다.' : (current?.content ?? memory.content)}</p>
      {loadError && <Alert variant='destructive'>{errorMessage(loadError)}</Alert>}
      {!state && (
        <div className='flex flex-wrap gap-2'>
          <Button size='sm' variant='primary' disabled={busy} onClick={() => confirmMemory.mutate({ memoryId: memory.id })}>
            기억하기
          </Button>
          <Button size='sm' variant='ghost' disabled={busy} onClick={() => rejectMemory.mutate({ memoryId: memory.id })}>
            이번 상담에만
          </Button>
        </div>
      )}
    </Card>
  );
}
