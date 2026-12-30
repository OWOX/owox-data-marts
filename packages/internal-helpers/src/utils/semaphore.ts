/** Runs at most `max` jobs at the same time. The other jobs wait in order. */
export class Semaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active < this.max) this.active++;
    else await new Promise<void>(resolve => this.queue.push(resolve));
    try {
      return await fn();
    } finally {
      // A waiting job takes over the slot, so a new job cannot get in between.
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }
}
