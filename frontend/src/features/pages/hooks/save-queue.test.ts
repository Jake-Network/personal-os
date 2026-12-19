import { describe, expect, it, vi } from 'vitest';

import { type PageFields, SaveQueue, type SaveStatus } from './save-queue';

class Conflict extends Error {}
class Offline extends Error {}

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

  it('reports a rejected save as an error and retries it on request with the same ID', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('422')).mockResolvedValueOnce({ version: 2 });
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
