import { type PagePatch } from '@/api-client/model';

/** The editable fields of one PATCH; request_id and expected_version are added by the queue. */
export type PageFields = Omit<PagePatch, 'request_id' | 'expected_version'>;

export type SaveStatus = 'saved' | 'pending' | 'saving' | 'retrying' | 'error' | 'conflict';

export interface SaveResult {
  version: number;
}

export interface SaveQueueOptions<R extends SaveResult> {
  version: number;
  send: (fields: PageFields, requestId: string, expectedVersion: number) => Promise<R>;
  newRequestId: () => string;
  isConflict: (error: unknown) => boolean;
  isUnreachable: (error: unknown) => boolean;
  /** The server refused the write and did not apply it (4xx): corrected fields may go out as a new request. */
  isRejected: (error: unknown) => boolean;
  onStatus: (status: SaveStatus, error?: unknown) => void;
  onSaved: (result: R, fields: PageFields) => void;
  /** Delays between automatic retries of an unreachable save (same request ID each time). */
  retryDelays?: number[];
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
}

/**
 * Serial, idempotent page saves.
 *
 * Edits merge into one pending patch; at most one request is in flight. A save that got no response is retried with
 * the same request ID and payload, so the server's receipt turns a duplicate into a replay instead of a second write;
 * it stays the one write in flight through its backoff, so a newer edit never overtakes it at the same version.
 * A version conflict stops the queue and keeps the unsaved fields, so nothing typed is lost and nothing is overwritten.
 * A save the server rejected was not applied, so the next edit (or Retry) sends the corrected fields as a new request.
 */
export class SaveQueue<R extends SaveResult> {
  private version: number;
  private pending: PageFields = {};
  /** The write whose outcome is not known yet, including while it waits to be retried. */
  private inflight: { fields: PageFields; requestId: string } | null = null;
  /** definitive: the server rejected it (not applied). Otherwise its outcome is unknown and only its own ID may resend it. */
  private failed: { fields: PageFields; requestId: string; definitive: boolean } | null = null;
  private waiters: ((saved: boolean) => void)[] = [];
  private timer: unknown = null;
  private retryTimer: unknown = null;
  private status: SaveStatus = 'saved';
  private disposed = false;

  constructor(private readonly options: SaveQueueOptions<R>) {
    this.version = options.version;
  }

  get currentStatus() {
    return this.status;
  }

  get currentVersion() {
    return this.version;
  }

  /** Everything not yet confirmed by the server, newest values winning. */
  unsaved(): PageFields {
    return { ...(this.failed?.fields ?? {}), ...(this.inflight?.fields ?? {}), ...this.pending };
  }

  get dirty() {
    return this.status !== 'saved';
  }

  edit(fields: PageFields, delay: number) {
    if (this.disposed) return;
    this.pending = { ...this.pending, ...fields };
    if (this.status === 'conflict') return;
    // An unknown outcome waits for Retry; a rejected save is superseded by the corrected fields.
    if (this.status === 'error' && !this.failed?.definitive) return;
    if (!this.inflight) this.setStatus('pending');
    this.clearTimer();
    this.timer = this.schedule(() => this.flush(), delay);
  }

  /** Send what is pending now (blur, page switch, unload). */
  flush() {
    this.clearTimer();
    if (this.disposed || this.inflight || this.status === 'conflict') return;
    if (this.failed) {
      if (!this.failed.definitive) return;
      this.pending = { ...this.failed.fields, ...this.pending };
      this.failed = null;
    }
    if (!Object.keys(this.pending).length) {
      if (this.status === 'pending' || this.status === 'error') this.setStatus('saved');
      return;
    }
    const fields = this.pending;
    this.pending = {};
    void this.send(fields, this.options.newRequestId(), 0);
  }

  /**
   * Retry a failed save. One whose outcome is unknown goes again with its original request ID and payload, then
   * whatever was typed since; one the server rejected goes out merged with the later edits under a new request ID.
   */
  retry() {
    if (this.disposed || this.inflight || !this.failed) return;
    if (this.failed.definitive) {
      this.flush();
      return;
    }
    const { fields, requestId } = this.failed;
    this.failed = null;
    void this.send(fields, requestId, 0);
  }

  /**
   * A write of this page made elsewhere in this tab (a move, a restore from trash) took the version from `expected`
   * to `next` without touching the body. Adopt it only when it started from our version, so a change made by someone
   * else still surfaces as a conflict.
   */
  acknowledge(expected: number, next: number) {
    if (this.version === expected && next > expected) this.version = next;
  }

  /** Sends what is pending and resolves true once everything typed is saved, false on an error or a conflict. */
  whenSaved(): Promise<boolean> {
    this.flush();
    if (this.status === 'saved') return Promise.resolve(true);
    if (this.disposed || this.status === 'error' || this.status === 'conflict') return Promise.resolve(false);
    return new Promise(resolve => this.waiters.push(resolve));
  }

  dispose() {
    this.disposed = true;
    this.clearTimer();
    if (this.retryTimer !== null) this.cancel(this.retryTimer);
    this.settle(false);
  }

  private async send(fields: PageFields, requestId: string, attempt: number) {
    this.inflight = { fields, requestId };
    this.setStatus(attempt ? 'retrying' : 'saving');
    try {
      const result = await this.options.send(fields, requestId, this.version);
      this.version = result.version;
      this.inflight = null;
      if (this.disposed) return;
      this.options.onSaved(result, fields);
      if (Object.keys(this.pending).length) this.flush();
      else this.setStatus('saved');
    } catch (error) {
      if (this.disposed) {
        this.inflight = null;
        return;
      }
      const delays = this.options.retryDelays ?? [1000, 2000, 4000, 8000, 15000];
      if (!this.options.isConflict(error) && this.options.isUnreachable(error) && attempt < delays.length) {
        // Still in flight: nothing else is sent until this write's outcome is known.
        this.setStatus('retrying', error);
        this.retryTimer = this.schedule(() => {
          this.retryTimer = null;
          if (!this.disposed) void this.send(fields, requestId, attempt + 1);
        }, delays[attempt]);
        return;
      }
      this.inflight = null;
      if (this.options.isConflict(error)) {
        this.pending = { ...fields, ...this.pending };
        this.setStatus('conflict', error);
        return;
      }
      this.failed = { fields, requestId, definitive: this.options.isRejected(error) };
      this.setStatus('error', error);
    }
  }

  private setStatus(status: SaveStatus, error?: unknown) {
    this.status = status;
    this.options.onStatus(status, error);
    if (status === 'saved') this.settle(true);
    else if (status === 'error' || status === 'conflict') this.settle(false);
  }

  private settle(saved: boolean) {
    const waiters = this.waiters;
    this.waiters = [];
    waiters.forEach(resolve => resolve(saved));
  }

  private schedule(fn: () => void, ms: number) {
    return (this.options.schedule ?? ((f, t) => setTimeout(f, t)))(fn, ms);
  }

  private cancel(handle: unknown) {
    (this.options.cancel ?? (h => clearTimeout(h as ReturnType<typeof setTimeout>)))(handle);
  }

  private clearTimer() {
    if (this.timer !== null) this.cancel(this.timer);
    this.timer = null;
  }
}
