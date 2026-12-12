import type { DbPool } from '../db/pool.js';

export interface AuditEntry {
  actorType: string;
  actorClientId?: string | null;
  onBehalfOfUserId?: string | null;
  onBehalfOfEmail?: string | null;
  action: string;
  scopeUsed?: string | null;
  outcome: string;
  detail?: Record<string, unknown>;
}

export async function writeAudit(pool: DbPool, e: AuditEntry): Promise<void> {
  await pool.query(
    `INSERT INTO audit_log
       (actor_type, actor_client_id, on_behalf_of_user_id, on_behalf_of_email, action, scope_used, outcome, detail)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      e.actorType,
      e.actorClientId ?? null,
      e.onBehalfOfUserId ?? null,
      e.onBehalfOfEmail ?? null,
      e.action,
      e.scopeUsed ?? null,
      e.outcome,
      JSON.stringify(e.detail ?? {}),
    ],
  );
}

/** Best-effort variant for hooks: never masks the original response. */
export async function writeAuditSafe(pool: DbPool, e: AuditEntry): Promise<void> {
  try {
    await writeAudit(pool, e);
  } catch (err) {
    console.error('audit write failed', err instanceof Error ? err.message : String(err));
  }
}
