import { API_SCOPES, SCOPE_LABELS } from './scopes.js';

export interface SessionVal {
  userId: string;
  email: string;
  name?: string;
}

export function esc(s: unknown): string {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const CSS = `
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f6f7f9;color:#1c2333}
header.top{background:#14324f;color:#fff;padding:12px 20px;display:flex;gap:18px;align-items:center;flex-wrap:wrap}
header.top a{color:#dbeafe;text-decoration:none} header.top a:hover{text-decoration:underline}
header.top .spacer{flex:1}
main{max-width:960px;margin:24px auto;padding:0 16px 48px}
.card{background:#fff;border:1px solid #dfe4ec;border-radius:10px;padding:18px 20px;margin-bottom:16px}
table{border-collapse:collapse;width:100%} th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #e5e9f0;vertical-align:top}
th{font-size:12px;text-transform:uppercase;color:#64748b}
.badge{display:inline-block;background:#e2e8f0;border-radius:999px;padding:2px 9px;margin:1px 2px;font-size:12px}
.badge.active{background:#dcfce7} .badge.revoked{background:#fee2e2}
code.scope{background:#f1f5f9;border-radius:4px;padding:1px 5px;font-size:12px;color:#475569}
button,.btn{background:#14324f;color:#fff;border:0;border-radius:6px;padding:8px 14px;cursor:pointer;text-decoration:none;display:inline-block}
button.secondary,.btn.secondary{background:#e2e8f0;color:#1c2333}
label.scope{display:block;padding:8px 10px;border:1px solid #e5e9f0;border-radius:8px;margin:6px 0;background:#fbfcfe;cursor:pointer}
.err{background:#fef2f2;border:1px solid #fecaca;color:#991b1b;border-radius:8px;padding:12px 16px;margin-bottom:14px}
.ok{background:#f0fdf4;border:1px solid #bbf7d0;color:#166534;border-radius:8px;padding:12px 16px;margin-bottom:14px}
.cred{font-family:ui-monospace,Menlo,monospace;background:#0f172a;color:#e2e8f0;padding:12px 14px;border-radius:8px;word-break:break-all}
.muted{color:#64748b;font-size:13px}
form.inline{display:inline}
`;

export function layout(title: string, body: string, session?: SessionVal | null): string {
  const navSession = session
    ? `<span>Signed in as ${esc(session.email)}</span>
       <form class="inline" method="POST" action="/auth/logout"><button type="submit" class="secondary">Log out</button></form>`
    : `<a href="/auth/login">Log in</a>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Core App</title><style>${CSS}</style></head>
<body>
<header class="top"><strong><a href="/">Core App</a></strong>
<a href="/my-apps">My Apps</a><a href="/connected">Connected Apps</a><a href="/audit">Audit Log</a>
<span class="spacer"></span>${navSession}</header>
<main><h1>${esc(title)}</h1>${body}</main>
</body></html>`;
}

export function errorPage(title: string, message: string, session?: SessionVal | null): string {
  return layout(title, `<div class="err">${esc(message)}</div><p><a class="btn secondary" href="/">Back to dashboard</a></p>`, session);
}

export function scopeCheckboxes(selected: string[] = []): string {
  return API_SCOPES.map((s) => {
    const checked = selected.includes(s) ? ' checked' : '';
    return `<label class="scope"><input type="checkbox" name="scopes" value="${esc(s)}"${checked}>
      <strong>${esc(SCOPE_LABELS[s] ?? s)}</strong><br><code class="scope">${esc(s)}</code></label>`;
  }).join('\n');
}

export function scopeBadges(scopes: string[] | null | undefined): string {
  if (!scopes || scopes.length === 0) return '<span class="muted">none</span>';
  return scopes.map((s) => `<span class="badge">${esc(s)}</span>`).join('');
}

export function fmtDate(v: unknown): string {
  if (!v) return '—';
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? String(v) : d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}
