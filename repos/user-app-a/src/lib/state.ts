export type LastOutcome =
  | { kind: 'idle'; at: string | null; message: string | null; accounts: unknown; errCode: string | null }
  | { kind: 'ok'; at: string; message: string | null; accounts: unknown; errCode: string | null }
  | { kind: 'error'; at: string; message: string; accounts: unknown; errCode: string | null };

/** In-memory last-result store (App A has no database, design §8.4). */
export class StateStore {
  private cur: LastOutcome = {
    kind: 'idle',
    at: null,
    message: null,
    accounts: null,
    errCode: null,
  };

  snapshot(): LastOutcome {
    return this.cur;
  }

  setOk(accounts: unknown, when: Date = new Date()): LastOutcome {
    this.cur = {
      kind: 'ok',
      at: when.toISOString(),
      message: null,
      accounts,
      errCode: null,
    };
    return this.cur;
  }

  setError(
    message: string,
    errCode: string | null = null,
    when: Date = new Date(),
  ): LastOutcome {
    this.cur = {
      kind: 'error',
      at: when.toISOString(),
      message,
      accounts: null,
      errCode,
    };
    return this.cur;
  }

  reset(): void {
    this.cur = {
      kind: 'idle',
      at: null,
      message: null,
      accounts: null,
      errCode: null,
    };
  }
}

export function createStateStore(): StateStore {
  return new StateStore();
}
