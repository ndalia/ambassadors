"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, fmtDay, fmtTime, post } from "@/lib/api";
import LiveDemo from "./LiveDemo";
import Operator from "./Operator";
import Outcomes from "./Outcomes";
import ConfigView from "./ConfigView";
import ProspectBranding from "./ProspectBranding";
import { BRAND_STORAGE_KEY, EMPTY_BRAND, ProspectBrand, brandColors, brandPresenter, parseBrand, prospectIdentity } from "@/lib/branding";

type Tab = "live" | "operator" | "outcomes" | "config";
const TABS: { key: Tab; label: string }[] = [
  { key: "live", label: "Live demo" },
  { key: "operator", label: "Operator queue" },
  { key: "outcomes", label: "Enterprise outcomes" },
  { key: "config", label: "Configuration" },
];

export interface Ctx {
  session: any;
  vertical: any;
  org: any;
  config: any;
  adminToken: string;
  operator: any;
  customerId: string;
  setCustomerId: (id: string) => void;
  customerToken: string;
  toast: (msg: string) => void;
  refreshSession: () => void;
  present: <T>(value: T) => T;
  prospectActive: boolean;
}

function read(key: string, fallback: string) {
  if (typeof window === "undefined") return fallback;
  return window.localStorage.getItem(key) || fallback;
}

export default function DemoApp() {
  const [session, setSession] = useState<any>(null);
  const [verticalId, setVerticalId] = useState("veterinary");
  const [customerId, setCustomerIdState] = useState("");
  const [tab, setTab] = useState<Tab>("live");
  const [config, setConfig] = useState<any>(null);
  const [openCount, setOpenCount] = useState(0);
  const [toastMsg, setToastMsg] = useState("");
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState("");
  const [brand, setBrand] = useState<ProspectBrand>({ ...EMPTY_BRAND });

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg(""), 3200);
  }, []);

  const refreshSession = useCallback(() => {
    api("/api/demo/session")
      .then((s) => {
        setSession(s);
        setError("");
      })
      .catch((e) => setError(String(e.message || e)));
  }, []);

  useEffect(() => {
    try { setBrand(parseBrand(window.sessionStorage.getItem(BRAND_STORAGE_KEY))); } catch {}
    setVerticalId(read("amb.vertical", "veterinary"));
    setCustomerIdState(read("amb.customer", ""));
    const hash = window.location.hash.replace("#", "") as Tab;
    if (TABS.some((t) => t.key === hash)) setTab(hash);
    refreshSession();
    const id = window.setInterval(refreshSession, 15000);
    const onHash = () => {
      const h = window.location.hash.replace("#", "") as Tab;
      if (TABS.some((t) => t.key === h)) setTab(h);
    };
    window.addEventListener("hashchange", onHash);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("hashchange", onHash);
    };
  }, [refreshSession]);

  const vertical = useMemo(() => session?.verticals.find((v: any) => v.id === verticalId) || session?.verticals[0], [session, verticalId]);
  const verticalConfig = config?.id === vertical?.id ? config : null;
  const originalOrg = vertical?.organizations[0];
  const org = useMemo(() => originalOrg && prospectIdentity(brand, originalOrg, verticalConfig?.agent?.role || "personal coordinator"), [brand, originalOrg, verticalConfig]);
  const present = useMemo(() => brandPresenter(originalOrg, org), [originalOrg, org]);
  const admin = org?.users.find((u: any) => u.role === "admin");
  const operator = org?.users.find((u: any) => u.role === "operator");
  const customers = org?.users.filter((u: any) => u.role === "customer") || [];
  const customer = customers.find((u: any) => u.customer_id === customerId) || customers[0];

  useEffect(() => {
    if (!vertical || !admin) return;
    let alive = true;
    api(`/api/verticals/${vertical.id}`, admin.token).then((value) => { if (alive) setConfig(value); }).catch(() => { if (alive) setConfig(null); });
    return () => { alive = false; };
  }, [vertical?.id, admin?.token]);

  useEffect(() => {
    if (!org || !admin) return;
    let alive = true;
    const load = () =>
      api(`/api/orgs/${org.id}/interventions?status=open`, admin.token)
        .then((rows) => alive && setOpenCount(rows.length))
        .catch(() => {});
    load();
    const id = window.setInterval(load, 2500);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [org?.id, admin?.token]);

  useEffect(() => {
    if (!org) return;
    const colors = brandColors(org.branding.accent);
    document.documentElement.style.setProperty("--accent", colors.accent);
    document.documentElement.style.setProperty("--accent-soft", org.branding.accent_soft || colors.soft);
    document.documentElement.style.setProperty("--accent-fg", colors.foreground);
    document.documentElement.style.setProperty("--accent-detail", colors.detail);
    document.title = `${org.name} · Ambassadors demo`;
  }, [org]);

  const changeBrand = (next: ProspectBrand) => {
    setBrand(next);
    try { window.sessionStorage.setItem(BRAND_STORAGE_KEY, JSON.stringify(next)); } catch {}
  };

  const chooseVertical = (id: string) => {
    setVerticalId(id);
    window.localStorage.setItem("amb.vertical", id);
    setCustomerIdState("");
    window.localStorage.removeItem("amb.customer");
  };
  const setCustomerId = (id: string) => {
    setCustomerIdState(id);
    window.localStorage.setItem("amb.customer", id);
  };
  const chooseTab = (t: Tab) => {
    setTab(t);
    window.history.replaceState(null, "", `#${t}`);
    window.scrollTo(0, 0);
  };

  const reset = async () => {
    if (!admin) return;
    setResetting(true);
    try {
      await post("/api/demo/reset", admin.token, {});
      toast("Demo reset to its seeded starting state");
      window.setTimeout(() => window.location.reload(), 400);
    } catch (e: any) {
      toast(`Reset failed: ${e.message}`);
      setResetting(false);
    }
  };

  if (!session || !vertical || !org || !customer) {
    return (
      <div className="shell">
        <div className="topbar">
          <div className="brand">
            <img src="/ambassadors-mark.png" alt="" /> Ambassadors
          </div>
        </div>
        <div className="empty">{error ? `Could not reach the demo API: ${error}` : "Loading demo…"}</div>
      </div>
    );
  }

  const ctx: Ctx = {
    session,
    vertical,
    org,
    config: present(verticalConfig),
    adminToken: admin.token,
    operator,
    customerId: customer.customer_id,
    setCustomerId,
    customerToken: customer.token,
    toast,
    refreshSession,
    present,
    prospectActive: !!brand.company.trim(),
  };

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <img src="/ambassadors-mark.png" alt="Ambassadors" />
          Ambassadors <small>Enterprise demo</small>
        </div>
        <div className="sel">
          <label htmlFor="vertical">Vertical</label>
          <select id="vertical" value={vertical.id} onChange={(e) => chooseVertical(e.target.value)}>
            {session.verticals.map((v: any) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </div>
        <div className="sel">
          <label>Enterprise</label>
          <select value={org.id} disabled>
            <option>{org.name}</option>
          </select>
        </div>
        <div className="sel">
          <label htmlFor="customer">Customer</label>
          <select id="customer" value={customer.customer_id} onChange={(e) => setCustomerId(e.target.value)}>
            {customers.map((c: any) => (
              <option key={c.customer_id} value={c.customer_id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="spacer" />
        <span className="pill gold" title="All integrations are simulated; no messages leave this demo">
          <span className="dot" /> {session.mode === "deterministic" ? <><span className="long">Deterministic </span>demo mode</> : `Live LLM · ${session.mode}`}
        </span>
        <span className="pill dark" title="Simulated demo clock (drives quiet hours and dates)">
          Demo clock · {fmtDay(session.simulated_time)} {fmtTime(session.simulated_time)}
        </span>
        <button className="btn small dark" onClick={reset} disabled={resetting}>
          {resetting ? "Resetting…" : "Reset demo"}
        </button>
      </header>
      <ProspectBranding brand={brand} onChange={changeBrand} restore={() => changeBrand({ ...EMPTY_BRAND })} org={org} role={verticalConfig?.agent?.role || "Personal coordinator"} />
      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t.key} className={`tab ${tab === t.key ? "active" : ""}`} onClick={() => chooseTab(t.key)}>
            {t.label}
            {t.key === "operator" && openCount > 0 && <span className="badge">{openCount}</span>}
          </button>
        ))}
      </nav>
      <main className="page">
        {tab === "live" && <LiveDemo ctx={ctx} goOperator={() => chooseTab("operator")} />}
        {tab === "operator" && <Operator ctx={ctx} goLive={() => chooseTab("live")} />}
        {tab === "outcomes" && <Outcomes ctx={ctx} />}
        {tab === "config" && <ConfigView ctx={ctx} />}
      </main>
      <div className="footer-note">Demo environment · integrations, records and metrics are simulated · no real customer data</div>
      {toastMsg && <div className="toast">{toastMsg}</div>}
    </div>
  );
}
