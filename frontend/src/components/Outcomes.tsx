"use client";

import { useEffect, useState } from "react";
import { api, fmtTime, money, pct } from "@/lib/api";
import type { Ctx } from "./DemoApp";

export default function Outcomes({ ctx }: { ctx: Ctx }) {
  const [m, setM] = useState<any>(null);
  const [rawActivity, setActivity] = useState<any[]>([]);
  const activity = ctx.present(rawActivity);
  useEffect(() => {
    const load = () => {
      api(`/api/orgs/${ctx.org.id}/metrics`, ctx.adminToken).then(setM).catch(() => {});
      api(`/api/orgs/${ctx.org.id}/activity`, ctx.adminToken).then(setActivity).catch(() => {});
    };
    load();
    const id = window.setInterval(load, 4000);
    return () => window.clearInterval(id);
  }, [ctx.org.id, ctx.adminToken]);
  if (!m) return <div className="empty">Loading metrics…</div>;
  const max = Math.max(1, ...m.daily.map((d: any) => d.cases));
  const a = m.assumptions;
  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="row between wrap">
        <div>
          <div className="eyebrow">{ctx.org.name} · last {m.window_days} days</div>
          <h2 style={{ margin: "2px 0 0", letterSpacing: "-0.02em" }}>Enterprise outcomes</h2>
        </div>
        <span className="tag warn">Simulated demo data · estimates from configured assumptions · {m.cases.live} live demo {m.cases.live === 1 ? "case" : "cases"} included</span>
      </div>
      <div className="kpis">
        <div className="card kpi"><div className="eyebrow">Cases handled</div><div className="v">{m.cases.total}</div><div className="s">{m.cases.active} in progress</div></div>
        <div className="card kpi"><div className="eyebrow">Completion rate</div><div className="v">{pct(m.rates.completion)}</div><div className="s">{m.cases.completed} completed</div></div>
        <div className="card kpi"><div className="eyebrow">Customer response</div><div className="v">{pct(m.rates.response)}</div><div className="s">avg {m.avg_response_minutes} min to reply</div></div>
        <div className="card kpi"><div className="eyebrow">Escalated to humans</div><div className="v">{pct(m.rates.escalation)}</div><div className="s">{m.interventions.open} open now</div></div>
        <div className="card kpi"><div className="eyebrow">{m.labels.appointments || "Appointments booked"}</div><div className="v">{m.appointments}</div><div className="s">with explicit approval</div></div>
        <div className="card kpi"><div className="eyebrow">Staff hours saved</div><div className="v">{m.hours_saved}</div><div className="s">estimated</div></div>
      </div>
      <div className="grid-2">
        <div className="card">
          <div className="card-h"><h3>Daily cases · last 14 days</h3><span className="small muted"><span style={{ color: "var(--accent-detail)" }}>■</span> completed <span style={{ color: "#d8cfbf" }}>■</span> other</span></div>
          <div className="card-b">
            <div className="bars">
              {m.daily.map((d: any) => (
                <div key={d.date} className="b" title={`${d.date}: ${d.cases} cases, ${d.completed} completed`}>
                  <i style={{ height: `${((d.cases - d.completed) / max) * 130}px`, background: "#d8cfbf", borderRadius: d.completed ? "4px 4px 0 0" : undefined }} />
                  <i style={{ height: `${(d.completed / max) * 130}px`, background: "var(--accent-detail)", borderRadius: d.cases - d.completed ? 0 : undefined }} />
                  <span>{d.date.slice(8)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="card">
          <div className="card-h"><h3>Estimated ROI</h3><span className="tag warn">estimate</span></div>
          <div className="card-b stack">
            <dl className="kv">
              <dt>Labor savings</dt><dd><b>{money(m.roi.labor_savings)}</b> <span className="muted small">{m.hours_saved} h × {money(a.labor_rate_per_hour)}/h</span></dd>
              {m.roi.revenue_influenced > 0 && (<><dt>Revenue influenced</dt><dd><b>{money(m.roi.revenue_influenced)}</b> <span className="muted small">{m.appointments} bookings × {money(a.appointment_value)} × {Math.round(a.booking_attribution * 100)}% attributed</span></dd></>)}
              <dt>Agent cost</dt><dd>{money(m.roi.agent_cost)} <span className="muted small">{money(a.platform_fee_per_month)} platform fee + {money(m.roi.usage_cost)} usage ({m.cases.total} cases, {m.messages} messages)</span></dd>
              <dt>Net value</dt><dd><b style={{ fontSize: 18 }}>{money(m.roi.net_value)}</b> <span className="tag ok">net of agent cost</span></dd>
            </dl>
            <div className="small muted">Assumptions (labor rate, booking value and attribution, platform fee, usage cost) are set in the vertical's YAML and listed under Configuration.</div>
          </div>
        </div>
      </div>
      <div className="grid-2">
        <div className="card">
          <div className="card-h"><h3>Workflows</h3></div>
          <div className="card-b">
            <table className="table">
              <thead><tr><th>Workflow</th><th>Cases</th><th>Completed</th><th>Rate</th></tr></thead>
              <tbody>
                {m.workflows.map((w: any) => (
                  <tr key={w.key}><td>{w.name}</td><td>{w.cases}</td><td>{w.completed}</td><td>{pct(w.cases ? w.completed / w.cases : 0)}</td></tr>
                ))}
              </tbody>
            </table>
            <div className="small muted" style={{ marginTop: 8 }}>Tool calls in live cases: {m.tool_calls.total} ({m.tool_calls.retried} failed attempts retried) · learnings awaiting review: {m.learnings_pending}</div>
          </div>
        </div>
        <div className="card">
          <div className="card-h"><h3>Live activity</h3><span className="small muted">audit trail</span></div>
          <div className="card-b feed">
            {activity.length === 0 && <div className="muted small">Run a scenario to see activity.</div>}
            {activity.slice(0, 14).map((e, i) => (
              <div key={i}><span className="muted" style={{ width: 62, flexShrink: 0 }}>{fmtTime(e.timestamp)}</span><span style={{ width: 110, flexShrink: 0 }}>{e.actor}</span><span className="mono">{e.action}</span></div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
