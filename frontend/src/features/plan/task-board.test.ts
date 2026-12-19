import { MutationObserver, QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { boardOrder } from './tasks-view';
import { groupTasks, type TaskColumn, taskColumn, trackMove } from './task-board';

describe('task board', () => {
  const tasks = [
    { id: 1, title: 'a', status: 'todo', due_on: '2026-12-21' },
    { id: 2, title: 'b', status: 'doing', due_on: null },
    { id: 3, title: 'c', status: 'done' },
    { id: 4, title: 'd', status: 'todo', due_on: '2026-12-20', priority: 'high' },
    { id: 5, title: 'e', status: 'weird' },
  ];

  it('puts unknown statuses in the to-do column', () => {
    expect(taskColumn(tasks[4])).toBe('todo');
  });

  it('groups by status, honouring a pending move', () => {
    const groups = groupTasks(tasks, { 2: 'done' });
    expect(groups.todo.map(t => t.id)).toEqual([1, 4, 5]);
    expect(groups.doing).toEqual([]);
    expect(groups.done.map(t => t.id)).toEqual([2, 3]);
  });

  it('clears each card when its own request settles, even when two moves overlap on one mutation', async () => {
    let moving: Record<number, TaskColumn> = {};
    const setMoving = (update: (m: Record<number, TaskColumn>) => Record<number, TaskColumn>) => {
      moving = update(moving);
    };
    const release: Record<number, () => void> = {};
    // The same observer `useMutation` uses: one mutation shared by both moves, as on the board.
    const observer = new MutationObserver(new QueryClient(), {
      mutationFn: ({ id }: { id: number }) =>
        new Promise<void>((resolve, reject) => {
          release[id] = id === 2 ? () => reject(new Error('fail')) : resolve;
        }),
    });
    const errors: unknown[] = [];
    const first = trackMove(setMoving, 1, 'done', () => observer.mutate({ id: 1 }), e => errors.push(e));
    const second = trackMove(setMoving, 2, 'doing', () => observer.mutate({ id: 2 }), e => errors.push(e));
    expect(moving).toEqual({ 1: 'done', 2: 'doing' });
    await Promise.resolve();
    release[2]();
    await second;
    expect(moving).toEqual({ 1: 'done' });
    release[1]();
    await first;
    expect(moving).toEqual({});
    expect(errors).toHaveLength(1);
  });

  it('orders a column by due date, undated last', () => {
    expect(boardOrder(tasks).map(t => t.id)).toEqual([4, 1, 2, 3, 5]);
  });
});
