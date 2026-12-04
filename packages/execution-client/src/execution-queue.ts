import { BrowserIntentJournal } from './journal';
import { priority, type ExecutionWork } from './execution-work';
import { operationProgress, type OperationObserver } from './read-batch';

type Job = {
  work: ExecutionWork;
  controller: AbortController;
  admitted: boolean;
  started: boolean;
  run(signal: AbortSignal): Promise<unknown>;
  resolve(value: unknown): void;
  reject(reason: unknown): void;
  observe?: OperationObserver | undefined;
};

/** No signing keys or replayable actions are persisted. Reload discards unsent commands. */
export class ExecutionQueue {
  readonly owner = crypto.randomUUID();
  private jobs = new Map<string, Job>();
  private listeners = new Set<(rows: ExecutionWork[]) => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pumping = false;
  private closed = false;
  private channel: BroadcastChannel | null = null;
  constructor(
    readonly journal: BrowserIntentJournal,
    readonly account: string,
  ) {
    if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`${journal.name}:queue:${account.toLowerCase()}`);
      this.channel.onmessage = () => {
        void this.publish(false);
        void this.pump();
      };
    }
  }
  subscribe(listener: (rows: ExecutionWork[]) => void) {
    this.listeners.add(listener);
    void this.publish();
    return () => {
      this.listeners.delete(listener);
    };
  }
  async publish(notify = true) {
    if (this.closed) return;
    try {
      const rows = await this.journal.work(this.account);
      if (this.closed) return;
      if (notify) this.channel?.postMessage(null);
      for (const listener of this.listeners) {
        try {
          listener(rows);
        } catch {
          /* observer only */
        }
      }
    } catch {
      /* admission remains fail-closed if storage is unavailable */
    }
  }
  enqueue<T>(
    work: ExecutionWork,
    available: string,
    fundsAt: number,
    run: (signal: AbortSignal) => Promise<T>,
    observe?: OperationObserver,
    members?: ExecutionWork[],
  ): Promise<T> {
    if (this.closed) return Promise.reject(new Error('SIGNING_CONTEXT_CHANGED'));
    if (this.jobs.has(work.id)) return Promise.reject(new Error('DUPLICATE_OPERATION'));
    return new Promise<T>((resolve, reject) => {
      const job: Job = {
        work,
        controller: new AbortController(),
        admitted: false,
        started: false,
        run,
        resolve: (v) => resolve(v as T),
        reject,
        observe,
      };
      this.jobs.set(work.id, job);
      void (
        members
          ? this.journal.reserveBatchWork(members, available, fundsAt)
          : this.journal.reserveWork(work, available, fundsAt)
      )
        .then(async () => {
          job.admitted = true;
          if (this.closed || job.controller.signal.aborted) {
            await this.journal.stopWork(this.account, work.id);
            throw new Error('QUEUE_REMOVED');
          }
          operationProgress(observe, 'queued', { queueId: work.id });
          void this.publish();
          void this.pump();
        })
        .catch((error) => {
          this.jobs.delete(work.id);
          reject(error);
        });
    });
  }
  async remove(id: string) {
    const job = this.jobs.get(id);
    if (!job) return false;
    if (!job.admitted) {
      job.controller.abort(new Error('QUEUE_REMOVED'));
      return true;
    }
    const stopped = await this.journal.stopWork(this.account, id);
    if (stopped) {
      job.controller.abort(new Error('QUEUE_REMOVED'));
      if (!job.started) {
        this.jobs.delete(id);
        job.reject(new Error('QUEUE_REMOVED'));
      }
      void this.publish();
      void this.pump();
    }
    return stopped;
  }
  private async pump() {
    if (this.closed || this.pumping) return;
    this.pumping = true;
    try {
      const pending = [...this.jobs.values()]
        .filter((j) => j.admitted && !j.started)
        .sort(
          (a, b) =>
            priority(a.work) - priority(b.work) ||
            a.work.createdAt - b.work.createdAt ||
            a.work.id.localeCompare(b.work.id),
        );
      for (const job of pending) {
        if (this.closed) break;
        try {
          if (Date.now() >= job.work.expiresAt) throw new Error('QUEUE_EXPIRED');
          const claimed = await this.journal.claimWork(this.account, job.work.id);
          if (!claimed) continue;
          job.controller.signal.throwIfAborted();
          job.started = true;
          operationProgress(job.observe, 'checking', { queueId: job.work.id });
          void this.execute(job);
        } catch (error) {
          this.jobs.delete(job.work.id);
          await this.journal.stopWork(this.account, job.work.id).catch(() => false);
          job.reject(error);
        }
      }
    } finally {
      this.pumping = false;
      if (
        !this.closed &&
        [...this.jobs.values()].some((j) => j.admitted && !j.started) &&
        !this.timer
      )
        this.timer = setTimeout(() => {
          this.timer = null;
          void this.pump();
        }, 150);
    }
  }
  private async execute(job: Job) {
    try {
      job.controller.signal.throwIfAborted();
      job.resolve(await job.run(job.controller.signal));
    } catch (error) {
      job.reject(error);
    } finally {
      this.jobs.delete(job.work.id);
      await this.journal.finishWork(this.account, job.work.id).catch(() => undefined);
      void this.publish();
      void this.pump();
    }
  }
  close() {
    this.closed = true;
    this.channel?.close();
    this.channel = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const job of this.jobs.values()) {
      job.controller.abort(new Error('SIGNING_CONTEXT_CHANGED'));
      if (!job.started) job.reject(new Error('SIGNING_CONTEXT_CHANGED'));
      if (job.admitted) void this.journal.stopWork(this.account, job.work.id).catch(() => false);
    }
    this.listeners.clear();
  }
}
