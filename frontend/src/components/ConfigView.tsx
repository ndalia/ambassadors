"use client";

import type { Ctx } from "./DemoApp";

export default function ConfigView({ ctx }: { ctx: Ctx }) {
  const c = ctx.config;
  if (!c) return <div className="empty">Loading configuration…</div>;
  return (
    <div className="stack" style={{ gap: 18 }}>
      <div>
        <div className="eyebrow">verticals/{c.id}.yaml · no vertical-specific code in the core engine</div>
        <h2 style={{ margin: "2px 0 4px", letterSpacing: "-0.02em" }}>{c.name}</h2>
        <div className="muted">{c.description}</div>
      </div>
      <div className="grid-2">
        <div className="card">
          <div className="card-h"><h3>Agent</h3><span className="tag">{c.agent.role}</span></div>
          <div className="card-b">{ctx.prospectActive && <div className="small muted">Prospect persona preview · original YAML and safety policies unchanged</div>}<pre className="json" style={{ whiteSpace: "pre-wrap" }}>{ctx.prospectActive ? c.agent.system_instructions.replaceAll("{agent_name}", () => ctx.org.branding.agent_name).replaceAll("{org_name}", () => ctx.org.name) : c.agent.system_instructions}</pre></div>
        </div>
        <div className="card">
          <div className="card-h"><h3>Entity schema & memory</h3></div>
          <div className="card-b stack">
            {Object.entries(c.entity_schemas).map(([k, s]: any) => (
              <div key={k}><b>{s.label}</b><div className="small muted">{s.fields.map((f: any) => f.label).join(" · ")}</div></div>
            ))}
            <div><b>Memory categories</b><div className="small muted">{c.memory_categories.map((m: any) => m.label).join(" · ")}</div></div>
          </div>
        </div>
      </div>
      <div className="card">
        <div className="card-h"><h3>Workflows</h3><span className="small muted">durable, step-by-step, resumable</span></div>
        <div className="card-b stack">
          {Object.entries(c.workflows).map(([k, w]: any) => (
            <div key={k}>
              <div className="row between"><b>{w.name}</b><span className="small muted">~{w.minutes_saved} staff minutes saved per case</span></div>
              <div className="row wrap" style={{ marginTop: 6, gap: 6 }}>
                {w.steps.map((s: any, i: number) => (
                  <span key={s.key} className={`tag ${s.type === "approval" ? "warn" : s.type === "human_escalation" ? "bad" : s.type === "tool" ? "info" : ""}`} title={s.when ? `only when ${s.when.path}` : ""}>
                    {i + 1}. {s.name}{s.when ? " *" : ""}
                  </span>
                ))}
              </div>
            </div>
          ))}
          <div className="small muted">* conditional step · amber = explicit approval · red = human review · blue = tool call</div>
        </div>
      </div>
      <div className="grid-2">
        <div className="card">
          <div className="card-h"><h3>Tools</h3><span className="small muted">all simulated in this demo</span></div>
          <div className="card-b">
            <table className="table">
              <thead><tr><th>Tool</th><th>System</th><th>Scope</th><th>Policy</th></tr></thead>
              <tbody>
                {c.tools.map((t: any) => (
                  <tr key={t.name}><td className="mono">{t.name}</td><td>{t.system}</td><td className="mono">{t.scope}</td><td>{t.policy === "requires_approval" ? <span className="tag warn">approval</span> : <span className="tag">auto</span>}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div className="card">
          <div className="card-h"><h3>Safety & escalation policies</h3></div>
          <div className="card-b stack">
            <div className="small muted">Checked in this order; the first match wins.</div>
            {c.escalation.map((e: any, i: number) => (
              <div key={e.policy} className="memory">
                <div className="row between"><b>{i + 1}. {e.label}</b><span className="tag bad">{e.action.replace(/_/g, " ")} → {e.assigned_role}</span></div>
                <div className="small muted">Triggers: {e.keywords.slice(0, 8).join(", ")}…</div>
              </div>
            ))}
            <div className="small muted">Proactive events: {c.events.map((e: any) => e.label).join(" · ")}</div>
          </div>
        </div>
      </div>
      {c.metrics && (
        <div className="card">
          <div className="card-h"><h3>ROI assumptions</h3><span className="small muted">used by Enterprise outcomes</span></div>
          <div className="card-b">
            <dl className="kv">
              <dt>Staff labor rate</dt><dd>${c.metrics.labor_rate_per_hour}/h</dd>
              {c.metrics.appointment_value != null && (<><dt>Value per booking</dt><dd>${c.metrics.appointment_value}</dd></>)}
              <dt>Bookings attributed to the agent</dt><dd>{Math.round((c.metrics.booking_attribution ?? 0.3) * 100)}%</dd>
              <dt>Platform fee</dt><dd>${c.metrics.platform_fee_per_month ?? 500}/month</dd>
              <dt>Usage cost</dt><dd>${c.metrics.agent_cost_per_case}/case + ${c.metrics.agent_cost_per_message}/message</dd>
            </dl>
          </div>
        </div>
      )}
    </div>
  );
}
