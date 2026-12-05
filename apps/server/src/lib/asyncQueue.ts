interface Waiter<T> {
  resolve: (result: IteratorResult<T>) => void;
  reject: (error: Error) => void;
}

/**
 * Unbounded async queue with a single consumer. Values pushed before the consumer asks are
 * buffered; `end(error)` lets the buffered values drain first and then rejects the iteration.
 * Overlapping `next()` calls are answered in call order.
 */
export class AsyncQueue<T> implements AsyncIterable<T> {
  private readonly buffer: T[] = [];
  private readonly waiters: Waiter<T>[] = [];
  private isEnded = false;
  private failure: Error | null = null;
  private consumerClaimed = false;

  get ended(): boolean {
    return this.isEnded;
  }

  push(value: T): void {
    if (this.isEnded) return;
    const waiter = this.waiters.shift();
    if (waiter === undefined) {
      this.buffer.push(value);
      return;
    }
    waiter.resolve({ value, done: false });
  }

  end(error?: Error): void {
    if (this.isEnded) return;
    this.isEnded = true;
    this.failure = error ?? null;
    for (const waiter of this.waiters.splice(0)) this.settleExhausted(waiter);
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    if (this.consumerClaimed) {
      throw new Error("AsyncQueue supports a single consumer");
    }
    this.consumerClaimed = true;
    return {
      next: () => this.next(),
      return: () => {
        this.abandon();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }

  private next(): Promise<IteratorResult<T>> {
    if (this.buffer.length > 0) {
      return Promise.resolve({ value: this.buffer.shift() as T, done: false });
    }
    if (this.isEnded) {
      return new Promise((resolve, reject) => this.settleExhausted({ resolve, reject }));
    }
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  private settleExhausted(waiter: Waiter<T>): void {
    const failure = this.failure;
    if (failure === null) {
      waiter.resolve({ value: undefined, done: true });
      return;
    }
    this.failure = null;
    waiter.reject(failure);
  }

  private abandon(): void {
    this.isEnded = true;
    this.failure = null;
    this.buffer.length = 0;
    for (const waiter of this.waiters.splice(0)) waiter.resolve({ value: undefined, done: true });
  }
}
