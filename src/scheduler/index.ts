/** Recurring jobs (milestones 1.3 and 1.6). One process per client, so no cross-process lock. */
import type { Logger } from 'pino';

export interface Job {
  name: string;
  everyMs: number;
  runOnStart?: boolean;
  /** Returns a small summary for the log. Must be safe to run twice. */
  run: () => Promise<Record<string, unknown> | void>;
}

export interface Scheduler {
  /** Stops new runs and waits for running jobs to finish. */
  stop: () => Promise<void>;
}

export function startScheduler(jobs: Job[], logger: Logger): Scheduler {
  const timers: NodeJS.Timeout[] = [];
  const running = new Map<string, Promise<void>>();
  let stopped = false;

  const tick = (job: Job) => {
    // A slow run is never overlapped by the next one.
    if (stopped || running.has(job.name)) return;
    const started = Date.now();
    const promise = job
      .run()
      .then((summary) => {
        logger.debug({ job: job.name, ms: Date.now() - started, ...summary }, 'job finished');
      })
      .catch((error: unknown) => {
        logger.error({ err: error, job: job.name }, 'job failed');
      })
      .finally(() => running.delete(job.name));
    running.set(job.name, promise);
  };

  for (const job of jobs) {
    if (job.runOnStart) tick(job);
    const timer = setInterval(() => tick(job), job.everyMs);
    timer.unref();
    timers.push(timer);
  }

  return {
    stop: async () => {
      stopped = true;
      timers.forEach(clearInterval);
      await Promise.all(running.values());
    },
  };
}
