import { describe, expect, it, vi } from 'vitest';

import { type PageFields, SaveQueue, type SaveStatus } from './save-queue';

class Conflict extends Error {}
class Offline extends Error {}
class Rejected extends Error {}

function setup(send: (fields: PageFields, requestId: string, version: number) => Promise<{ version: number }>) {
  const timers: { fn: () => void; ms: number }[] = [];
  const statuses: SaveStatus[] = [];
  const saved: PageFields[] = [];
  let n = 0;
  const queue = new SaveQueue({
    version: 1,
    send,
    newRequestId: () => `r${++n}`,
    isConflict: e => e instanceof Conflict,
    isUnreachable: e => e instanceof Offline,
    isRejected: e => e instanceof Rejected,
    onStatus: s => statuses.push(s),
    onSaved: (_r, f) => saved.push(f),
    retryDelays: [10, 20],
    schedule: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length - 1;
    },
    cancel: h => {
      timers[h as number] = { fn: () => {}, ms: -1 };
    },
  });
  const tick = async () => {
    const pending = timers.splice(0);
    pending.forEach(t => t.fn());
    await new Promise(r => setTimeout(r, 0));
  };
  return { queue, statuses, saved, tick, timers };
}

describe('SaveQueue', () => {
  it('debounces edits into one patch and tracks the version', async () => {
    const send = vi.fn(async (_f: PageFields, _r: string, v: number) => ({ version: v + 1 }));
    const { queue, tick, saved } = setup(send);
    queue.edit({ title: 'a' }, 500);
    queue.edit({ title: 'ab', content: { type: 'doc' } }, 500);
    await tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]).toEqual([{ title: 'ab', content: { type: 'doc' } }, 'r1', 1]);
    expect(saved).toEqual([{ title: 'ab', content: { type: 'doc' } }]);
    expect([queue.currentStatus, queue.currentVersion]).toEqual(['saved', 2]);
  });

  it('keeps one request in flight and sends later edits with the new version', async () => {
    let release!: (v: { version: number }) => void;
    const send = vi.fn((_f: PageFields, _r: string, v: number) =>
      v === 1 ? new Promise<{ version: number }>(r => (release = r)) : Promise.resolve({ version: v + 1 }),
    );
    const { queue, tick } = setup(send);
    queue.edit({ title: 'a' }, 0);
    await tick();
    queue.edit({ title: 'b' }, 0);
    await tick();
    expect(send).toHaveBeenCalledTimes(1);
    release({ version: 2 });
    await tick();
    expect(send.mock.calls[1]).toEqual([{ title: 'b' }, 'r2', 2]);
  });

  it('retries an unreachable save with the same request ID and payload', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Offline()).mockResolvedValueOnce({ version: 2 });
    const { queue, tick, statuses } = setup(send);
    queue.edit({ title: 'a' }, 0);
    await tick();
    await tick();
    expect(send.mock.calls.map(c => [c[0], c[1]])).toEqual([
      [{ title: 'a' }, 'r1'],
      [{ title: 'a' }, 'r1'],
    ]);
    expect(statuses.at(-1)).toBe('saved');
  });

  it('stops on a conflict and keeps every unsaved field', async () => {
    const send = vi.fn().mockRejectedValue(new Conflict());
    const { queue, tick } = setup(send);
    queue.edit({ content: { type: 'doc', n: 1 } }, 0);
    await tick();
    queue.edit({ title: 'later' }, 0);
    await tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(queue.currentStatus).toBe('conflict');
    expect(queue.unsaved()).toEqual({ content: { type: 'doc', n: 1 }, title: 'later' });
  });

  it('keeps a write waiting to be retried in flight, so a newer edit cannot overtake it', async () => {
    let release!: (v: { version: number }) => void;
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Offline())
      .mockImplementationOnce(() => new Promise(r => (release = r)))
      .mockImplementation(async (_f: PageFields, _r: string, v: number) => ({ version: v + 1 }));
    const { queue, tick, timers } = setup(send);
    queue.edit({ title: 'old' }, 0);
    await tick();
    expect(queue.currentStatus).toBe('retrying');
    // Typing during the backoff: its debounce fires before the retry does.
    queue.edit({ title: 'new' }, 0);
    const due = timers.splice(0);
    const retryTimer = due.find(t => t.ms === 10)!;
    const flushTimer = due.find(t => t.ms === 0)!;
    flushTimer.fn();
    expect(send).toHaveBeenCalledTimes(1);
    retryTimer.fn();
    expect(send.mock.calls[1]).toEqual([{ title: 'old' }, 'r1', 1]);
    release({ version: 2 });
    await tick();
    expect(send.mock.calls[2]).toEqual([{ title: 'new' }, 'r2', 2]);
    expect(send).toHaveBeenCalledTimes(3);
    expect([queue.currentStatus, queue.currentVersion]).toEqual(['saved', 3]);
  });

  it('sends corrected fields as a new request after the server rejected a save', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Rejected()).mockResolvedValueOnce({ version: 2 });
    const { queue, tick } = setup(send);
    queue.edit({ content: { type: 'doc', bad: true }, title: 't' }, 0);
    await tick();
    expect(queue.currentStatus).toBe('error');
    // Undo removes what was rejected: the next edit goes out on its own, merged, under a fresh ID.
    queue.edit({ content: { type: 'doc' } }, 0);
    await tick();
    expect(send.mock.calls[1]).toEqual([{ content: { type: 'doc' }, title: 't' }, 'r2', 1]);
    expect(queue.currentStatus).toBe('saved');
  });

  it('retries a rejected save under a new request ID', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Rejected()).mockResolvedValueOnce({ version: 2 });
    const { queue, tick } = setup(send);
    queue.edit({ title: 'x' }, 0);
    await tick();
    queue.retry();
    await tick();
    expect(send.mock.calls[1][1]).toBe('r2');
    expect(queue.currentStatus).toBe('saved');
  });

  it('adopts a version from a write this tab made only when it started from the same version', () => {
    const { queue } = setup(vi.fn());
    queue.acknowledge(5, 6);
    expect(queue.currentVersion).toBe(1);
    queue.acknowledge(1, 2);
    expect(queue.currentVersion).toBe(2);
  });

  it('resolves whenSaved after the pending save lands, and false on a failure', async () => {
    const send = vi.fn().mockResolvedValueOnce({ version: 2 }).mockRejectedValueOnce(new Rejected());
    const { queue, tick } = setup(send);
    queue.edit({ title: 'a' }, 500);
    const first = queue.whenSaved();
    await tick();
    await expect(first).resolves.toBe(true);
    queue.edit({ title: 'b' }, 500);
    const second = queue.whenSaved();
    await tick();
    await expect(second).resolves.toBe(false);
    await expect(queue.whenSaved()).resolves.toBe(false);
  });

  it('retries a save with an unknown outcome on request with the same ID', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('500')).mockResolvedValueOnce({ version: 2 });
    const { queue, tick } = setup(send);
    queue.edit({ title: 'x' }, 0);
    await tick();
    expect(queue.currentStatus).toBe('error');
    queue.retry();
    await tick();
    expect(send.mock.calls[1][1]).toBe('r1');
    expect(queue.currentStatus).toBe('saved');
  });
});
