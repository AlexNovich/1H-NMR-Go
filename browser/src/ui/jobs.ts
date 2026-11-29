declare const BUNDLED_WORKER: string;

export class Jobs {
  private readonly worker: Worker;
  private readonly url: string;
  private ticket = 0;
  private pending: { id: number; resolve: (value: unknown) => void; reject: (error: Error) => void } | undefined;
  constructor() {
    this.url = URL.createObjectURL(new Blob([BUNDLED_WORKER], { type: "text/javascript" }));
    try { this.worker = new Worker(this.url); }
    catch (error) { URL.revokeObjectURL(this.url); throw error; }
    this.worker.onmessage = event => {
      if (this.pending?.id !== event.data.id) return;
      const pending = this.pending!;
      this.pending = undefined;
      if (event.data.error) pending.reject(new Error(event.data.error));
      else pending.resolve(event.data.result);
    };
    this.worker.onerror = () => this.stop("The browser could not run the local worker.");
  }
  call<T>(action: string, ...args: unknown[]): Promise<T> {
    if (this.pending) return Promise.reject(new Error("A job is already running."));
    const id = ++this.ticket;
    return new Promise<T>((resolve, reject) => {
      this.pending = { id, resolve: value => resolve(value as T), reject };
      try { this.worker.postMessage({ id, action, args }); }
      catch (error) { this.pending = undefined; reject(error); }
    });
  }
  stop(message = "Cancelled.") {
    this.worker.terminate();
    URL.revokeObjectURL(this.url);
    this.pending?.reject(new DOMException(message, message === "Cancelled." ? "AbortError" : "OperationError"));
    this.pending = undefined;
  }
}
