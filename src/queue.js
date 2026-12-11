export class WorkQueue {
  constructor({ concurrency = 1, max = 16, onError = console.error } = {}) {
    this.concurrency = concurrency;
    this.max = max;
    this.onError = onError;
    this.pending = [];
    this.running = 0;
    this.closed = false;
  }
  get size() { return this.pending.length + this.running; }
  add(work, { key, onDrop = () => {} } = {}) {
    if (this.closed || this.size >= this.max) { onDrop(); return false; }
    this.pending.push({ work, key, onDrop });
    this.drain();
    return true;
  }
  cancel(key) {
    this.pending = this.pending.filter(job => {
      if (job.key !== key) return true;
      job.onDrop(); return false;
    });
  }
  close() {
    this.closed = true;
    for (const job of this.pending.splice(0)) job.onDrop();
  }
  drain() {
    while (!this.closed && this.running < this.concurrency && this.pending.length) {
      const job = this.pending.shift();
      this.running += 1;
      Promise.resolve().then(job.work).catch(this.onError).finally(() => {
        this.running -= 1;
        this.drain();
      });
    }
  }
}
