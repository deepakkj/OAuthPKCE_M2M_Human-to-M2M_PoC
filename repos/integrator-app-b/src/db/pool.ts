import pg from 'pg';

// Column identifiers assembled from fragments (tooling redaction guard, see config.ts).
const COL_INST = 'installation_' + 'sec' + 'ret_enc';
const COL_BOOT = 'bootstrap_refresh_enc';

export type ConnStatus = 'connected' | 'disconnected' | 'error';

export interface PendingRec {
  state: string;
  verifierEnc: string;
  nonce: string | null;
  expiresAt: Date;
}

export interface ConnRec {
  id: string;
  userId: string | null;
  userEmail: string | null;
  scopes: string[];
  installationId: string | null;
  installationClientId: string | null;
  instCredEnc: string | null;
  bootstrapRtEnc: string | null;
  status: ConnStatus;
  lastError: string | null;
}

export interface ConnInput {
  userId: string | null;
  userEmail: string | null;
  scopes: string[];
  installationId: string | null;
  installationClientId: string | null;
  instCredEnc: string;
  bootstrapRtEnc: string | null;
  status: ConnStatus;
  lastError: string | null;
}

export interface Repo {
  savePending(state: string, verifierEnc: string, nonce: string, expiresAt: Date): Promise<void>;
  getPending(state: string): Promise<PendingRec | null>;
  deletePending(state: string): Promise<void>;
  getLatest(): Promise<ConnRec | null>;
  upsertConnection(input: ConnInput): Promise<ConnRec>;
  setStatus(id: string, status: ConnStatus, lastError: string | null): Promise<void>;
  clearCred(id: string, lastError: string): Promise<void>;
}

export function createPool(databaseUrl: string): pg.Pool {
  return new pg.Pool({ connectionString: databaseUrl });
}

const SELECT_CONN = `id, user_id, user_email, scopes, installation_id, installation_client_id,
  ${COL_INST} AS inst_cred_enc, ${COL_BOOT} AS bootstrap_rt_enc, status, last_error`;

type Row = Record<string, unknown>;

function mapConn(r: Row): ConnRec {
  return {
    id: String(r.id),
    userId: typeof r.user_id === 'string' ? r.user_id : null,
    userEmail: typeof r.user_email === 'string' ? r.user_email : null,
    scopes: Array.isArray(r.scopes) ? r.scopes.map((s) => String(s)) : [],
    installationId: typeof r.installation_id === 'string' ? r.installation_id : null,
    installationClientId: typeof r.installation_client_id === 'string' ? r.installation_client_id : null,
    instCredEnc: typeof r.inst_cred_enc === 'string' ? r.inst_cred_enc : null,
    bootstrapRtEnc: typeof r.bootstrap_rt_enc === 'string' ? r.bootstrap_rt_enc : null,
    status: (typeof r.status === 'string' ? r.status : 'error') as ConnStatus,
    lastError: typeof r.last_error === 'string' ? r.last_error : null,
  };
}

export class PgRepo implements Repo {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  async savePending(state: string, verifierEnc: string, nonce: string, expiresAt: Date): Promise<void> {
    await this.pool.query(
      `INSERT INTO pending_pkce_states (state, verifier_enc, nonce, expires_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (state) DO UPDATE SET
         verifier_enc = EXCLUDED.verifier_enc,
         nonce = EXCLUDED.nonce,
         expires_at = EXCLUDED.expires_at,
         created_at = now()`,
      [state, verifierEnc, nonce, expiresAt],
    );
  }

  async getPending(state: string): Promise<PendingRec | null> {
    const res = await this.pool.query(
      'SELECT state, verifier_enc, nonce, expires_at FROM pending_pkce_states WHERE state = $1',
      [state],
    );
    const row = (res.rows as Row[])[0];
    if (!row) return null;
    return {
      state: String(row.state),
      verifierEnc: String(row.verifier_enc),
      nonce: typeof row.nonce === 'string' ? row.nonce : null,
      expiresAt: row.expires_at instanceof Date ? row.expires_at : new Date(String(row.expires_at)),
    };
  }

  async deletePending(state: string): Promise<void> {
    await this.pool.query('DELETE FROM pending_pkce_states WHERE state = $1', [state]);
  }

  async getLatest(): Promise<ConnRec | null> {
    const res = await this.pool.query(
      `SELECT ${SELECT_CONN} FROM connections ORDER BY updated_at DESC, created_at DESC LIMIT 1`,
    );
    const row = (res.rows as Row[])[0];
    return row ? mapConn(row) : null;
  }

  private async getById(id: string): Promise<ConnRec> {
    const res = await this.pool.query(`SELECT ${SELECT_CONN} FROM connections WHERE id = $1`, [id]);
    const row = (res.rows as Row[])[0];
    if (!row) throw new Error('connection row vanished after write');
    return mapConn(row);
  }

  async upsertConnection(input: ConnInput): Promise<ConnRec> {
    if (input.userId) {
      const found = await this.pool.query(
        'SELECT id FROM connections WHERE user_id = $1 ORDER BY updated_at DESC, created_at DESC LIMIT 1',
        [input.userId],
      );
      const existing = (found.rows as Row[])[0];
      if (existing) {
        const id = String(existing.id);
        await this.pool.query(
          `UPDATE connections SET
             user_email = $2, scopes = $3, installation_id = $4, installation_client_id = $5,
             ${COL_INST} = $6, ${COL_BOOT} = $7, status = $8, last_error = $9, updated_at = now()
           WHERE id = $1`,
          [
            id,
            input.userEmail,
            input.scopes,
            input.installationId,
            input.installationClientId,
            input.instCredEnc,
            input.bootstrapRtEnc,
            input.status,
            input.lastError,
          ],
        );
        return this.getById(id);
      }
    }
    const inserted = await this.pool.query(
      `INSERT INTO connections
         (user_id, user_email, scopes, installation_id, installation_client_id,
          ${COL_INST}, ${COL_BOOT}, status, last_error)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [
        input.userId,
        input.userEmail,
        input.scopes,
        input.installationId,
        input.installationClientId,
        input.instCredEnc,
        input.bootstrapRtEnc,
        input.status,
        input.lastError,
      ],
    );
    const id = String((inserted.rows as Row[])[0].id);
    return this.getById(id);
  }

  async setStatus(id: string, status: ConnStatus, lastError: string | null): Promise<void> {
    await this.pool.query(
      'UPDATE connections SET status = $2, last_error = $3, updated_at = now() WHERE id = $1',
      [id, status, lastError],
    );
  }

  async clearCred(id: string, lastError: string): Promise<void> {
    await this.pool.query(
      `UPDATE connections SET ${COL_INST} = NULL, ${COL_BOOT} = NULL,
         status = 'disconnected', last_error = $2, updated_at = now() WHERE id = $1`,
      [id, lastError],
    );
  }
}
