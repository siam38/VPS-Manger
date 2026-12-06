export interface SaveQueue<T> {
  enqueue(snapshot: T): Promise<void>;
  flush(): Promise<void>;
  clearPending(): void;
  readonly busy: boolean;
}

/** At most one write runs and one latest snapshot waits behind it. */
export function createSaveQueue<T, R>(options: {
  write: (snapshot: T) => Promise<R>;
  onSaved: (snapshot: T, result: R) => void;
  onError: (error: unknown) => void;
  onBusyChange?: (busy: boolean) => void;
  coalesce?: (pending: T, latest: T) => T;
}): SaveQueue<T> {
  let pending: { snapshot: T } | null = null;
  let running = false;
  let waiters: Array<() => void> = [];

  const flush = () => running
    ? new Promise<void>(resolve => { waiters.push(resolve); })
    : Promise.resolve();

  const drain = async () => {
    running = true;
    options.onBusyChange?.(true);
    while (pending) {
      const { snapshot } = pending;
      pending = null;
      try {
        const result = await options.write(snapshot);
        options.onSaved(snapshot, result);
      } catch (error) {
        options.onError(error);
      }
    }
    running = false;
    options.onBusyChange?.(false);
    const finished = waiters;
    waiters = [];
    finished.forEach(resolve => resolve());
  };

  return {
    enqueue(snapshot) {
      pending = { snapshot: pending && options.coalesce
        ? options.coalesce(pending.snapshot, snapshot) : snapshot };
      if (!running) void drain();
      return flush();
    },
    flush,
    clearPending() { pending = null; },
    get busy() { return running; },
  };
}
