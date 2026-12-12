// Scope catalog — single source of truth mirrored from design.md §2.
// Defined in core-auth-server (Keycloak client scopes) and mirrored here.

export const API_SCOPES = [
  'profile:read',
  'accounts:read',
  'transactions:read',
  'transactions:write',
] as const;
export type ApiScope = (typeof API_SCOPES)[number];

export const BOOTSTRAP_SCOPES = ['installations:write', 'offline_access'] as const;

export const SCOPE_LABELS: Record<string, string> = {
  'profile:read': 'View your profile (name, email)',
  'accounts:read': 'View your demo accounts',
  'transactions:read': 'View your demo transactions',
  'transactions:write': 'Create demo transactions',
  'installations:write': 'Set up the integrator connection (setup only)',
  offline_access: "Stay connected when you're away (setup only)",
};

export function isApiScope(s: string): s is ApiScope {
  return (API_SCOPES as readonly string[]).includes(s);
}

/** token scopes ∩ API catalog, in catalog order (design §8.2 step 2). */
export function capToApiCatalog(granted: string[]): ApiScope[] {
  const set = new Set(granted);
  return API_SCOPES.filter((s) => set.has(s));
}
