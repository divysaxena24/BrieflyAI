/**
 * Shared Promise.allSettled concurrency helper for independent operations.
 *
 * - Executes independent tasks concurrently (with optional bounded concurrency).
 * - Collects fulfilled values and rejected errors separately so one failure
 *   never interrupts successful operations.
 */

export interface SettledFailure {
  label: string;
  error: unknown;
}

export interface SettledBatchResult<T> {
  fulfilled: Array<{ label: string; value: T }>;
  rejected: SettledFailure[];
  allFailed: boolean;
  allSucceeded: boolean;
}

/**
 * Simple bounded concurrency limiter (no external dependency).
 */
export function createConcurrencyLimiter(maxConcurrent: number) {
  const limit = Math.max(1, Math.floor(maxConcurrent));
  let active = 0;
  const queue: Array<() => void> = [];

  const next = () => {
    while (active < limit && queue.length > 0) {
      const start = queue.shift()!;
      start();
    }
  };

  return function run<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const execute = () => {
        active++;
        fn()
          .then(resolve, reject)
          .finally(() => {
            active--;
            next();
          });
      };
      if (active < limit) execute();
      else queue.push(execute);
    });
  };
}

/**
 * Execute labeled independent async tasks using `Promise.allSettled()`.
 */
export async function settleTasks<T>(
  tasks: ReadonlyArray<{ label: string; run: () => Promise<T> }>,
  options: { concurrency?: number } = {},
): Promise<SettledBatchResult<T>> {
  if (tasks.length === 0) {
    return { fulfilled: [], rejected: [], allFailed: false, allSucceeded: true };
  }

  const limiter =
    options.concurrency && options.concurrency > 0
      ? createConcurrencyLimiter(options.concurrency)
      : null;

  const settled = await Promise.allSettled(
    tasks.map((task) => (limiter ? limiter(task.run) : task.run())),
  );

  const fulfilled: Array<{ label: string; value: T }> = [];
  const rejected: SettledFailure[] = [];

  settled.forEach((outcome, index) => {
    const label = tasks[index].label;
    if (outcome.status === "fulfilled") {
      fulfilled.push({ label, value: outcome.value });
    } else {
      rejected.push({ label, error: outcome.reason });
    }
  });

  return {
    fulfilled,
    rejected,
    allFailed: fulfilled.length === 0 && rejected.length > 0,
    allSucceeded: rejected.length === 0,
  };
}

