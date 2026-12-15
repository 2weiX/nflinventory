// The "already saving" guard behind the scan page's confirm buttons: a double click lands before React re-renders,
// so the guard has to be synchronous and outside component state. Pure, so it can be tested.

export class InFlight<K> {
  private ids = new Set<K>();
  /** True and marks the key busy, or false when it already is: the caller must then do nothing. */
  start(key: K): boolean {
    if (this.ids.has(key)) return false;
    this.ids.add(key);
    return true;
  }
  finish(key: K) {
    this.ids.delete(key);
  }
  has(key: K) {
    return this.ids.has(key);
  }
  /** A copy, for React state. */
  snapshot(): Set<K> {
    return new Set(this.ids);
  }

  /** Runs `fn` unless this key is already running; resolves to `{ ran: false }` then. The key is released even when `fn` throws. */
  async once<T>(key: K, fn: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false }> {
    if (!this.start(key)) return { ran: false };
    try {
      return { ran: true, value: await fn() };
    } finally {
      this.finish(key);
    }
  }
}
