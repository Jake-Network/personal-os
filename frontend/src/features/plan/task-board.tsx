'use client';

import { type DragEvent, useMemo, useState } from 'react';

import { MoreHorizontal } from 'lucide-react';

import { useUpdateTaskStatus } from '@/api-client/generated/personal-data/personal-data';
import { notify } from '@/components/notify';
import { StatusBadge } from '@/components/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { compareKeys } from '@/lib/utils/zoned';

import type { Row } from '@/features/personal-data/api/resource-api';
import { useInvalidateResource } from '@/features/personal-data/hooks/use-resource';
import { dueLabel } from '@/features/pages/record-links';

export const TASK_COLUMNS = ['todo', 'doing', 'done'] as const;
export type TaskColumn = (typeof TASK_COLUMNS)[number];
const COLUMN_LABEL: Record<TaskColumn, string> = { todo: '할 일', doing: '진행 중', done: '완료' };
const DRAG_TYPE = 'application/x-personal-os-task';

export const taskColumn = (task: Row): TaskColumn => (TASK_COLUMNS as readonly string[]).includes(String(task.status)) ? (task.status as TaskColumn) : 'todo';

/** Tasks per status column, keeping the order given; `moving` holds the column a pending change is moving a task to. */
export function groupTasks(tasks: Row[], moving: Record<number, TaskColumn> = {}): Record<TaskColumn, Row[]> {
  const groups: Record<TaskColumn, Row[]> = { todo: [], doing: [], done: [] };
  for (const task of tasks) groups[moving[task.id] ?? taskColumn(task)].push(task);
  return groups;
}

/**
 * Marks a card as moving until its own request settles. Each move awaits its own promise: a mutation's per-call
 * `mutate` callbacks only fire for the latest call, which would leave an earlier card pending forever.
 */
export async function trackMove(
  setMoving: (update: (moving: Record<number, TaskColumn>) => Record<number, TaskColumn>) => void,
  id: number,
  column: TaskColumn,
  request: () => Promise<unknown>,
  onError: (error: unknown) => void,
): Promise<void> {
  setMoving(m => ({ ...m, [id]: column }));
  try {
    await request();
  } catch (error) {
    onError(error);
  } finally {
    setMoving(m => {
      const rest = { ...m };
      delete rest[id];
      return rest;
    });
  }
}

/** The task list as a status board: drag a card, or use its menu, to change the status. */
export function TaskBoard({ tasks, goals, today, onOpen }: { tasks: Row[]; goals: Map<number, Row>; today: string; onOpen: (task: Row) => void }) {
  const invalidate = useInvalidateResource();
  // Status only: the cached row may be older than a title or due date saved elsewhere, so it is never sent back.
  const update = useUpdateTaskStatus({ mutation: { onSettled: () => invalidate('tasks') } });
  const [moving, setMoving] = useState<Record<number, TaskColumn>>({});
  const [over, setOver] = useState<TaskColumn | null>(null);
  const groups = useMemo(() => groupTasks(tasks, moving), [tasks, moving]);
  const byId = useMemo(() => new Map(tasks.map(task => [task.id, task])), [tasks]);

  const move = (task: Row, column: TaskColumn) => {
    if (task.id in moving || taskColumn(task) === column) return;
    void trackMove(setMoving, task.id, column, () => update.mutateAsync({ itemId: task.id, data: { status: column } }), notify.error);
  };

  return (
    <div className='grid grid-cols-1 gap-3 md:grid-cols-3'>
      {TASK_COLUMNS.map(column => (
        <div
          key={column}
          role='group'
          aria-label={`${COLUMN_LABEL[column]} ${groups[column].length}개`}
          onDragOver={event => {
            if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            if (over !== column) setOver(column);
          }}
          onDragLeave={event => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(o => (o === column ? null : o));
          }}
          onDrop={(event: DragEvent) => {
            event.preventDefault();
            setOver(null);
            const task = byId.get(Number(event.dataTransfer.getData(DRAG_TYPE)));
            if (task) move(task, column);
          }}
          className={cn('flex min-h-32 flex-col gap-1.5 rounded-lg bg-muted/50 p-2 transition-colors', over === column && 'bg-accent ring-2 ring-primary/30')}>
          <div className='flex items-center gap-1.5 px-1 pb-1'>
            <StatusBadge value={column} label={COLUMN_LABEL[column]} />
            <span className='text-xs tabular-nums text-faint'>{groups[column].length}</span>
          </div>
          {groups[column].map(task => (
            <TaskCard
              key={task.id}
              task={task}
              goal={typeof task.goal_id === 'number' ? goals.get(task.goal_id) : undefined}
              today={today}
              pending={task.id in moving}
              onOpen={() => onOpen(task)}
              onMove={target => move(task, target)}
            />
          ))}
          {groups[column].length === 0 && <p className='px-1 py-3 text-center text-xs text-faint'>여기로 끌어 놓기</p>}
        </div>
      ))}
    </div>
  );
}

function TaskCard({
  task,
  goal,
  today,
  pending,
  onOpen,
  onMove,
}: {
  task: Row;
  goal?: Row;
  today: string;
  pending: boolean;
  onOpen: () => void;
  onMove: (column: TaskColumn) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const due = typeof task.due_on === 'string' ? task.due_on : null;
  const done = taskColumn(task) === 'done';
  const overdue = !done && due !== null && compareKeys(due, today) < 0;
  return (
    <div
      draggable={!pending}
      onDragStart={event => {
        event.dataTransfer.setData(DRAG_TYPE, String(task.id));
        event.dataTransfer.effectAllowed = 'move';
        setDragging(true);
      }}
      onDragEnd={() => setDragging(false)}
      aria-busy={pending}
      className={cn(
        'group relative cursor-grab rounded-md border bg-card p-2.5 transition-shadow hover:shadow-sm active:cursor-grabbing',
        dragging && 'opacity-40',
        pending && 'opacity-70',
      )}>
      <button
        type='button'
        onClick={onOpen}
        className={cn(
          'line-clamp-2 break-all pr-6 text-left text-sm font-medium after:absolute after:inset-0 after:rounded-md focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring',
          done && 'text-faint line-through',
        )}>
        {String(task.title)}
      </button>
      <div className='mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground'>
        {due && !done && <span className={cn('tabular-nums', overdue && 'text-destructive')}>{dueLabel(due, today)}</span>}
        {goal && <span className='truncate'>목표 · {String(goal.title)}</span>}
        {task.priority === 'high' && !done && <Badge variant='warning'>중요</Badge>}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant='ghost'
            size='icon-sm'
            disabled={pending}
            aria-label={`${String(task.title)} 상태 바꾸기`}
            className='absolute right-1 top-1 z-10 size-6 opacity-0 focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100'>
            <MoreHorizontal aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align='end'>
          <DropdownMenuLabel>상태 바꾸기</DropdownMenuLabel>
          {TASK_COLUMNS.map(column => (
            <DropdownMenuItem key={column} disabled={taskColumn(task) === column} onSelect={() => onMove(column)}>
              {COLUMN_LABEL[column]}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
