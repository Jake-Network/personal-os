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
 * the same request ID and payload, so the server's receipt turns a duplicate into a replay instead of a second write.
 * A version conflict stops the queue and keeps the unsaved fields, so nothing typed is lost and nothing is overwritten.
 */
export class SaveQueue<R extends SaveResult> {
  private version: number;
  private pending: PageFields = {};
  private inflight: { fields: PageFields; requestId: string } | null = null;
  private failed: { fields: PageFields; requestId: string } | null = null;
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
    if (this.status === 'conflict' || this.status === 'error') return;
    this.setStatus(this.inflight ? 'saving' : 'pending');
    this.clearTimer();
    this.timer = this.schedule(() => this.flush(), delay);
  }

  /** Send what is pending now (blur, page switch, unload). */
  flush() {
    this.clearTimer();
    if (this.disposed || this.inflight || this.failed || this.status === 'conflict') return;
    if (!Object.keys(this.pending).length) return;
    const fields = this.pending;
    this.pending = {};
    void this.send(fields, this.options.newRequestId(), 0);
  }

  /** Retry a failed save with its original request ID, then whatever was typed since. */
  retry() {
    if (this.disposed || this.inflight || !this.failed) return;
    const { fields, requestId } = this.failed;
    this.failed = null;
    void this.send(fields, requestId, 0);
  }

  dispose() {
    this.disposed = true;
    this.clearTimer();
    if (this.retryTimer !== null) this.cancel(this.retryTimer);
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
      this.inflight = null;
      if (this.disposed) return;
      if (this.options.isConflict(error)) {
        this.pending = { ...fields, ...this.pending };
        this.setStatus('conflict', error);
        return;
      }
      const delays = this.options.retryDelays ?? [1000, 2000, 4000, 8000, 15000];
      if (this.options.isUnreachable(error) && attempt < delays.length) {
        this.setStatus('retrying', error);
        this.retryTimer = this.schedule(() => {
          this.retryTimer = null;
          void this.send(fields, requestId, attempt + 1);
        }, delays[attempt]);
        return;
      }
      this.failed = { fields, requestId };
      this.setStatus('error', error);
    }
  }

  private setStatus(status: SaveStatus, error?: unknown) {
    this.status = status;
    this.options.onStatus(status, error);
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
