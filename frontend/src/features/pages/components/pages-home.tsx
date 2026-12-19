'use client';

import { type DragEvent, type MouseEvent, type ReactNode, useMemo, useState } from 'react';

import { keepPreviousData, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Columns3, FileText, List, MoreHorizontal, Plus, Search, SearchX, Table2, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { updatePage, useGetPageTree, useListPages } from '@/api-client/generated/pages/pages';
import { type PageSummary } from '@/api-client/model';
import { EmptyState } from '@/components/empty-state';
import { notify } from '@/components/notify';
import { listRowClassName, PageHeader, Section } from '@/components/page-container';
import { QueryStatus } from '@/components/query-status';
import { Skeleton } from '@/components/skeleton';
import { StatusBadge } from '@/components/status-badge';
import { ChipGroup, SegmentedControl } from '@/components/toggle-group';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { dateOnly, relative } from '@/lib/utils/format';
import { useDebouncedValue } from '@/lib/utils/use-debounced-value';

import {
  invalidatePage,
  invalidatePageLists,
  isConflict,
  KIND_LABEL,
  KINDS,
  newRequestId,
  pageErrorMessage,
  pageHref,
  STATUS_LABEL,
  untitled,
} from '../api';
import { useNewPage } from '../hooks/use-new-page';
import { PAGE_TEMPLATES, type PageTemplate } from '../templates';
import {
  BOARD_COLUMNS,
  collectTags,
  DEFAULT_SORT,
  EMPTY_FILTER,
  filterPages,
  groupByStatus,
  isFiltering,
  nextSort,
  type PageFilter,
  recentlyEdited,
  type SortKey,
  type SortState,
  sortPages,
  type StatusColumn,
  statusColumn,
} from '../views';
import { PageIcon } from './page-icon';
import { ReviewQueue } from './review-queue';

type View = 'table' | 'board' | 'list';

const SEARCH_LIMIT = 200;
const COLUMN_LABEL: Record<StatusColumn, string> = { ...(STATUS_LABEL as Record<Exclude<StatusColumn, 'none'>, string>), none: '상태 없음' };
const DRAG_TYPE = 'application/x-personal-os-page';

/** The workspace home: start from a template, jump back into recent pages, and browse every page as a table, board or list. */
export function PagesHome() {
  const newPage = useNewPage();
  const tree = useGetPageTree();
  const pages = useMemo(() => tree.data ?? [], [tree.data]);

  return (
    <div className='mx-auto max-w-[960px] px-6 py-8'>
      <PageHeader
        title='모든 페이지'
        description='노트, 회의록, 회고, 일기를 한곳에서 찾고 정리합니다.'
        actions={
          <Button variant='primary' onClick={() => void newPage()}>
            <Plus aria-hidden />새 페이지
          </Button>
        }
      />
      <TemplateGallery />
      <RecentPages pages={pages} pending={tree.isPending} />
      <ReviewQueue pages={pages} />
      <PageDatabase pages={pages} tree={tree} />
    </div>
  );
}

function TemplateGallery() {
  const newPage = useNewPage();
  const [creating, setCreating] = useState<string | null>(null);

  const start = async (template: PageTemplate) => {
    setCreating(template.id);
    try {
      await newPage({ template });
    } finally {
      setCreating(null);
    }
  };

  return (
    <Section title='템플릿으로 시작'>
      <div className='grid grid-cols-2 gap-2 pt-1 sm:grid-cols-3 lg:grid-cols-4'>
        {PAGE_TEMPLATES.map(template => (
          <button
            key={template.id}
            type='button'
            disabled={creating !== null}
            aria-busy={creating === template.id}
            onClick={() => void start(template)}
            className='group flex flex-col items-start gap-1 rounded-lg border bg-card p-3 text-left transition-colors hover:border-primary/40 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait disabled:opacity-60'>
            <span aria-hidden className='text-2xl leading-none transition-transform group-hover:scale-110'>
              {template.icon}
            </span>
            <span className='mt-1.5 text-sm font-medium'>{creating === template.id ? '만드는 중…' : template.label}</span>
            <span className='line-clamp-2 text-xs text-muted-foreground'>{template.description}</span>
          </button>
        ))}
      </div>
    </Section>
  );
}

function RecentPages({ pages, pending }: { pages: PageSummary[]; pending: boolean }) {
  const recent = useMemo(() => recentlyEdited(pages, 6), [pages]);
  if (!pending && !recent.length) return null;
  return (
    <Section title='최근 수정'>
      <div className='grid grid-cols-2 gap-2 pt-1 sm:grid-cols-3'>
        {pending
          ? Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className='h-[92px]' />)
          : recent.map(page => (
              <Link
                key={page.id}
                href={pageHref(page.id)}
                className='flex min-w-0 flex-col gap-1 rounded-lg border bg-card p-3 transition-colors hover:border-primary/40 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'>
                <PageIcon page={page} className='text-2xl' />
                <span className='mt-1.5 truncate text-sm font-medium'>{untitled(page)}</span>
                <span className='truncate text-xs text-muted-foreground'>
                  {KIND_LABEL[page.kind] ?? page.kind} · {relative(page.updated_at)}
                </span>
              </Link>
            ))}
      </div>
    </Section>
  );
}

function PageDatabase({ pages, tree }: { pages: PageSummary[]; tree: ReturnType<typeof useGetPageTree> }) {
  const newPage = useNewPage();
  const [view, setView] = useState<View>('table');
  const [text, setText] = useState('');
  const [filter, setFilter] = useState<PageFilter>(EMPTY_FILTER);
  const [sort, setSort] = useState<SortState>(DEFAULT_SORT);
  const q = useDebouncedValue(text.trim(), 250);
  // Body text is only searchable on the server; without a query the tree already holds every page outside the trash.
  const search = useListPages({ q, limit: SEARCH_LIMIT }, { query: { enabled: !!q, placeholderData: keepPreviousData } });
  const source = q ? search : tree;
  const base: PageSummary[] = useMemo(() => (q ? (search.data ?? []) : pages), [q, search.data, pages]);
  const tags = useMemo(() => collectTags(pages), [pages]);
  const rows = useMemo(() => sortPages(filterPages(base, filter), sort), [base, filter, sort]);
  const filtering = isFiltering(filter) || !!text.trim();
  const clear = () => {
    setFilter(EMPTY_FILTER);
    setText('');
  };

  return (
    <Section
      title='페이지'
      count={source.data ? rows.length : undefined}
      actions={
        <SegmentedControl
          label='보기'
          value={view}
          onChange={setView}
          options={[
            { value: 'table', label: '표', icon: Table2 },
            { value: 'board', label: '보드', icon: Columns3 },
            { value: 'list', label: '목록', icon: List },
          ]}
        />
      }>
      <div className='mb-3 flex flex-col gap-2 pt-1'>
        <div className='flex items-center gap-2'>
          <div className='relative max-w-xs flex-1'>
            <Search aria-hidden className='pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint' />
            <Input
              type='search'
              value={text}
              onChange={e => setText(e.target.value)}
              placeholder='제목과 본문에서 찾기'
              aria-label='페이지 검색'
              className='pl-8'
            />
          </div>
          {q && search.isFetching && <span className='text-xs text-faint'>찾는 중…</span>}
          {filtering && (
            <Button variant='ghost' size='sm' onClick={clear}>
              <X aria-hidden />
              필터 지우기
            </Button>
          )}
        </div>
        <FilterRow label='종류'>
          <ChipGroup
            label='종류'
            value={filter.kinds}
            onChange={kinds => setFilter(f => ({ ...f, kinds }))}
            options={KINDS.map(kind => ({ value: kind, label: KIND_LABEL[kind] }))}
          />
        </FilterRow>
        <FilterRow label='상태'>
          <ChipGroup
            label='상태'
            value={filter.statuses}
            onChange={statuses => setFilter(f => ({ ...f, statuses }))}
            options={BOARD_COLUMNS.map(column => ({ value: column, label: COLUMN_LABEL[column] }))}
          />
        </FilterRow>
        {tags.length > 0 && (
          <FilterRow label='태그'>
            <ChipGroup
              label='태그'
              value={filter.tags}
              onChange={tags => setFilter(f => ({ ...f, tags }))}
              options={tags.map(tag => ({ value: tag, label: `#${tag}` }))}
            />
          </FilterRow>
        )}
      </div>

      {q && search.data?.length === SEARCH_LIMIT && (
        <p className='mb-2 text-xs text-warning'>검색 결과가 많아 최근 수정한 {SEARCH_LIMIT}개만 보여줍니다. 검색어를 더 구체적으로 입력하세요.</p>
      )}
      {!source.data ? (
        <QueryStatus pending={source.isPending} error={source.error} retry={source.refetch} label='페이지' rows={5} />
      ) : rows.length === 0 ? (
        filtering ? (
          <EmptyState
            icon={SearchX}
            title='조건에 맞는 페이지가 없습니다'
            action={
              <Button size='sm' onClick={clear}>
                필터 지우기
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={FileText}
            title='아직 페이지가 없습니다'
            action={
              <Button size='sm' variant='primary' onClick={() => void newPage()}>
                <Plus aria-hidden />첫 페이지 만들기
              </Button>
            }>
            위 템플릿에서 시작하거나 빈 페이지를 만들어 보세요.
          </EmptyState>
        )
      ) : view === 'table' ? (
        <PageTable rows={rows} sort={sort} onSort={key => setSort(s => nextSort(s, key))} />
      ) : view === 'board' ? (
        <PageBoard rows={rows} />
      ) : (
        <PageList rows={rows} />
      )}
    </Section>
  );
}

function FilterRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className='flex items-start gap-3'>
      <span className='w-8 shrink-0 pt-1.5 text-xs text-faint'>{label}</span>
      {children}
    </div>
  );
}

const TABLE_COLUMNS: { key: SortKey; label: string; className?: string }[] = [
  { key: 'title', label: '제목', className: 'w-[38%]' },
  { key: 'kind', label: '종류' },
  { key: 'status', label: '상태' },
  { key: 'record_date', label: '기록 날짜' },
  { key: 'tags', label: '태그' },
  { key: 'updated_at', label: '수정' },
];

function PageTable({ rows, sort, onSort }: { rows: PageSummary[]; sort: SortState; onSort: (key: SortKey) => void }) {
  const router = useRouter();
  // The title is the real link; the rest of the row is a mouse convenience.
  const openRow = (event: MouseEvent, id: number) => {
    if ((event.target as HTMLElement).closest('a, button')) return;
    router.push(pageHref(id));
  };
  return (
    <Table>
      <TableHeader>
        <TableRow>
          {TABLE_COLUMNS.map(column => {
            const active = sort.key === column.key;
            return (
              <TableHead
                key={column.key}
                className={cn('px-2', column.className)}
                aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                <button
                  type='button'
                  onClick={() => onSort(column.key)}
                  className={cn(
                    'inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active && 'text-foreground',
                  )}>
                  {column.label}
                  {active && (sort.dir === 'asc' ? <ArrowUp className='size-3' aria-hidden /> : <ArrowDown className='size-3' aria-hidden />)}
                </button>
              </TableHead>
            );
          })}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(page => (
          <TableRow key={page.id} onClick={e => openRow(e, page.id)} className='cursor-pointer hover:bg-muted/60'>
            <TableCell className='max-w-0 px-3 py-1.5 align-middle'>
              <Link
                href={pageHref(page.id)}
                className='flex min-w-0 items-center gap-2 rounded font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'>
                <PageIcon page={page} className='text-base' />
                <span className='truncate'>{untitled(page)}</span>
              </Link>
            </TableCell>
            <TableCell className='whitespace-nowrap py-1.5 align-middle text-muted-foreground'>{KIND_LABEL[page.kind] ?? page.kind}</TableCell>
            <TableCell className='whitespace-nowrap py-1.5 align-middle'>
              {page.status ? <StatusBadge value={page.status} label={STATUS_LABEL[page.status]} /> : <span className='text-faint'>—</span>}
            </TableCell>
            <TableCell className='whitespace-nowrap py-1.5 align-middle text-muted-foreground'>{dateOnly(page.record_date)}</TableCell>
            <TableCell className='py-1.5 align-middle'>
              <Tags tags={page.tags} />
            </TableCell>
            <TableCell className='whitespace-nowrap py-1.5 align-middle text-muted-foreground'>{relative(page.updated_at)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function Tags({ tags, max = 3 }: { tags: string[]; max?: number }) {
  if (!tags.length) return <span className='text-faint'>—</span>;
  return (
    <span className='flex flex-wrap gap-1'>
      {tags.slice(0, max).map(tag => (
        <Badge key={tag}>#{tag}</Badge>
      ))}
      {tags.length > max && <span className='text-xs text-faint'>+{tags.length - max}</span>}
    </span>
  );
}

function PageBoard({ rows }: { rows: PageSummary[] }) {
  const queryClient = useQueryClient();
  // Optimistic column per page while its status change is in flight.
  const [moving, setMoving] = useState<Record<number, StatusColumn>>({});
  const [over, setOver] = useState<StatusColumn | null>(null);
  const groups = useMemo(() => groupByStatus(rows, moving), [rows, moving]);

  const move = async (page: PageSummary, column: StatusColumn) => {
    if (page.id in moving || statusColumn(page) === column) return;
    setMoving(m => ({ ...m, [page.id]: column }));
    const settle = () =>
      setMoving(m => {
        const rest = { ...m };
        delete rest[page.id];
        return rest;
      });
    try {
      await updatePage(page.id, { request_id: newRequestId(), expected_version: page.version, status: column === 'none' ? null : column });
      await Promise.all([invalidatePageLists(queryClient), invalidatePage(queryClient, page.id)]);
      settle();
    } catch (error) {
      settle();
      notify.error(isConflict(error) ? '다른 곳에서 먼저 수정한 페이지입니다. 최신 내용으로 다시 불러왔습니다.' : pageErrorMessage(error));
      void invalidatePageLists(queryClient);
    }
  };

  const byId = useMemo(() => new Map(rows.map(page => [page.id, page])), [rows]);
  const dropOn = (event: DragEvent, column: StatusColumn) => {
    event.preventDefault();
    setOver(null);
    const page = byId.get(Number(event.dataTransfer.getData(DRAG_TYPE)));
    if (page) void move(page, column);
  };
  const dragOver = (event: DragEvent, column: StatusColumn) => {
    if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (over !== column) setOver(column);
  };

  return (
    <div className='grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4'>
      {BOARD_COLUMNS.map(column => (
        <div
          key={column}
          role='group'
          aria-label={`${COLUMN_LABEL[column]} ${groups[column].length}개`}
          onDragOver={e => dragOver(e, column)}
          onDragLeave={e => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(o => (o === column ? null : o));
          }}
          onDrop={e => dropOn(e, column)}
          className={cn(
            'flex min-h-32 flex-col gap-1.5 rounded-lg bg-muted/50 p-2 transition-colors',
            over === column && 'bg-accent ring-2 ring-primary/30',
          )}>
          <div className='flex items-center gap-1.5 px-1 pb-1'>
            {column === 'none' ? (
              <span className='text-xs font-medium text-muted-foreground'>{COLUMN_LABEL[column]}</span>
            ) : (
              <StatusBadge value={column} label={COLUMN_LABEL[column]} />
            )}
            <span className='text-xs tabular-nums text-faint'>{groups[column].length}</span>
          </div>
          {groups[column].map(page => (
            <BoardCard key={page.id} page={page} pending={page.id in moving} onMove={target => void move(page, target)} />
          ))}
          {groups[column].length === 0 && <p className='px-1 py-3 text-center text-xs text-faint'>여기로 끌어 놓기</p>}
        </div>
      ))}
    </div>
  );
}

function BoardCard({ page, pending, onMove }: { page: PageSummary; pending: boolean; onMove: (column: StatusColumn) => void }) {
  const [dragging, setDragging] = useState(false);
  return (
    <div
      draggable={!pending}
      onDragStart={e => {
        e.dataTransfer.setData(DRAG_TYPE, String(page.id));
        e.dataTransfer.effectAllowed = 'move';
        setDragging(true);
      }}
      onDragEnd={() => setDragging(false)}
      aria-busy={pending}
      className={cn(
        'group relative cursor-grab rounded-md border bg-card p-2.5 transition-shadow hover:shadow-sm active:cursor-grabbing',
        dragging && 'opacity-40',
        pending && 'opacity-70',
      )}>
      <Link
        href={pageHref(page.id)}
        draggable={false}
        className='flex min-w-0 items-start gap-1.5 pr-6 text-sm font-medium after:absolute after:inset-0 after:rounded-md focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring'>
        <PageIcon page={page} className='mt-0.5' />
        <span className='line-clamp-2 break-all'>{untitled(page)}</span>
      </Link>
      <div className='mt-1.5 flex flex-wrap items-center gap-1 text-xs text-muted-foreground'>
        <span>{KIND_LABEL[page.kind] ?? page.kind}</span>
        <span aria-hidden>·</span>
        <span>{relative(page.updated_at)}</span>
      </div>
      {page.tags.length > 0 && (
        <div className='mt-1.5'>
          <Tags tags={page.tags} max={2} />
        </div>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant='ghost'
            size='icon-sm'
            disabled={pending}
            aria-label={`${untitled(page)} 상태 바꾸기`}
            className='absolute right-1 top-1 z-10 size-6 opacity-0 focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100'>
            <MoreHorizontal aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align='end'>
          <DropdownMenuLabel>상태 바꾸기</DropdownMenuLabel>
          {BOARD_COLUMNS.map(column => (
            <DropdownMenuItem key={column} disabled={statusColumn(page) === column} onSelect={() => onMove(column)}>
              {COLUMN_LABEL[column]}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function PageList({ rows }: { rows: PageSummary[] }) {
  return (
    <ul className='flex flex-col'>
      {rows.map(page => (
        <li key={page.id}>
          <Link href={pageHref(page.id)} className={cn(listRowClassName, 'items-center gap-2 py-1.5')}>
            <PageIcon page={page} className='text-base' />
            <span className='min-w-0 flex-1 truncate font-medium'>{untitled(page)}</span>
            {page.status && <StatusBadge value={page.status} label={STATUS_LABEL[page.status]} />}
            <span className='hidden w-20 shrink-0 text-xs text-muted-foreground sm:inline'>{KIND_LABEL[page.kind] ?? page.kind}</span>
            <span className='w-16 shrink-0 text-right text-xs text-faint'>{relative(page.updated_at)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
