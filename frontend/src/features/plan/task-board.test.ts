import { describe, expect, it } from 'vitest';

import { boardOrder } from './tasks-view';
import { groupTasks, taskColumn } from './task-board';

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

  it('orders a column by due date, undated last', () => {
    expect(boardOrder(tasks).map(t => t.id)).toEqual([4, 1, 2, 3, 5]);
  });
});
