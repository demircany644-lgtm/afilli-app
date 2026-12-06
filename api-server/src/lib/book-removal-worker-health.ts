/** Per-process diagnostics only. Durable/global delay detection comes from SQL. */
export class BookRemovalWorkerHealth {
  private state = {
    workerRunning: false,
    workerLastAttemptAt: null as string | null,
    workerLastSuccessAt: null as string | null,
    workerFailureSince: null as string | null,
    workerConsecutiveFailures: 0,
  };

  started(now = new Date()) {
    this.state.workerRunning = true;
    this.state.workerLastAttemptAt = now.toISOString();
  }

  succeeded(now = new Date()) {
    this.state.workerRunning = false;
    this.state.workerLastSuccessAt = now.toISOString();
    this.state.workerFailureSince = null;
    this.state.workerConsecutiveFailures = 0;
  }

  failed(now = new Date()) {
    this.state.workerRunning = false;
    this.state.workerFailureSince ??= now.toISOString();
    this.state.workerConsecutiveFailures++;
  }

  snapshot() { return { ...this.state }; }
}

export const BOOK_REMOVAL_WARNING_SECONDS = 30;
export const BOOK_REMOVAL_CRITICAL_SECONDS = 300;
export const bookRemovalWorkerHealth = new BookRemovalWorkerHealth();

export function bookRemovalHealthStatus(pendingCount: number, oldestDelaySeconds: number, failures: number) {
  if (failures >= 3 || (pendingCount > 0 && oldestDelaySeconds >= BOOK_REMOVAL_CRITICAL_SECONDS)) return 'critical';
  if (failures > 0 || (pendingCount > 0 && oldestDelaySeconds >= BOOK_REMOVAL_WARNING_SECONDS)) return 'warning';
  return pendingCount > 0 ? 'pending' : 'healthy';
}
