export type Json = any;

export async function api<T = Json>(path: string, token?: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers || {}),
    },
    cache: "no-store",
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      detail = (await res.json()).detail ?? detail;
    } catch {}
    throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
  return res.json();
}

export const post = <T = Json>(path: string, token: string, body: unknown) =>
  api<T>(path, token, { method: "POST", body: JSON.stringify(body) });

export function fmtTime(iso?: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function fmtDay(iso?: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function money(n: number) {
  return n.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

export function pct(n: number) {
  return `${Math.round(n * 100)}%`;
}

export const STATUS_LABEL: Record<string, string> = {
  running: "Working",
  waiting_customer: "Waiting on customer",
  waiting_approval: "Awaiting approval",
  waiting_human: "With staff",
  waiting_external: "Waiting on external system",
  blocked: "Blocked by policy",
  completed: "Completed",
  cancelled: "Cancelled",
};
