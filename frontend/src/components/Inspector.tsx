"use client";

import { useState } from "react";
import { api, fmtDay, fmtTime, STATUS_LABEL } from "@/lib/api";
import type { Ctx } from "./DemoApp";

const ICON: Record<string, string> = { completed: "✓", running: "•", waiting: "…", blocked: "!", failed: "!", rejected: "×", skipped: "–", cancelled: "–", pending: "" };
const TYPE_LABEL: Record<string, string> = { tool: "Tool", customer_message: "Message", approval: "Approval", human_escalation: "Human review", wait_external: "External", memory_update: "Memory", complete: "Complete", schedule_event: "Schedule" };

export default function Inspector({ ctx, snap: rawSnap, reload }: { ctx: Ctx; snap: any; reload: () => void }) {
  const snap = ctx.present(rawSnap);
  const [tab, setTab] = useState<"workflow" | "memory" | "reasoning" | "records">("workflow");
  const [editing, setEditing] = useState<string>("");
  const [editText, setEditText] = useState("");
  const [query, setQuery] = useState("");
  const [rawResults, setResults] = useState<any[] | null>(null);
  const results = ctx.present(rawResults);
  const [newFact, setNewFact] = useState("");
  const [newType, setNewType] = useState("");
  const entity = snap?.entities?.[0];
  const schema = entity && ctx.config?.entity_schemas?.[entity.type];
  const focus = snap?.focus_case;
  const categories: Record<string, string> = Object.fromEntries((ctx.config?.memory_categories || []).map((c: any) => [c.key, c.label]));

  const saveMemory = async (id: string) => {
    await api(`/api/memories/${id}`, ctx.adminToken, { method: "PATCH", body: JSON.stringify({ content: editText }) });
    setEditing("");
    ctx.toast("Memory corrected — the agent will use the updated fact");
    reload();
  };
  const deleteMemory = async (id: string) => {
    await api(`/api/memories/${id}`, ctx.adminToken, { method: "DELETE" });
    reload();
  };
  const addMemory = async () => {
    if (!newFact.trim()) return;
    const type = newType || ctx.config?.memory_categories?.[0]?.key;
    await api(`/api/customers/${ctx.customerId}/memories`, ctx.adminToken, { method: "POST", body: JSON.stringify({ content: newFact.trim(), type, entity_id: entity?.id }) });
    setNewFact("");
    ctx.toast("Fact added — the agent will use it from now on");
    reload();
  };
  const search = async () => {
    if (!query.trim()) return setResults(null);
    setResults(await api(`/api/customers/${ctx.customerId}/memories?q=${encodeURIComponent(query)}`, ctx.adminToken));
  };

  const reasoning = (snap?.messages || []).filter((m: any) => m.meta?.reasoning).slice(-8).reverse();

  return (
    <div className="card">
      <div className="card-h" style={{ flexDirection: "column", alignItems: "stretch" }}>
        <div className="row between">
          <h3>Agent inspector</h3>
          <span className="small muted">What {ctx.org.branding.agent_name} knows and is doing</span>
        </div>
        <div className="subtabs">
          {(["workflow", "memory", "reasoning", "records"] as const).map((t) => (
            <button key={t} className={tab === t ? "active" : ""} onClick={() => setTab(t)}>
              {t === "workflow" ? "Workflow" : t === "memory" ? "Context & memory" : t === "reasoning" ? "Reasoning" : "Records & audit"}
            </button>
          ))}
        </div>
      </div>
      <div className="card-b">
        {tab === "workflow" &&
          (!focus ? (
            <div className="empty">No workflow yet. Start a scenario or fire a proactive event to watch the agent work.</div>
          ) : (
            <div className="stack">
              <div>
                <div className="row between">
                  <span className="eyebrow">{focus.workflow_name}</span>
                  <span className={`tag ${focus.status === "completed" ? "ok" : focus.status === "cancelled" ? "bad" : focus.status === "waiting_human" ? "bad" : "warn"}`}>{STATUS_LABEL[focus.status] || focus.status}</span>
                </div>
                <div style={{ fontWeight: 600, marginTop: 4 }}>{focus.objective}</div>
                <div className="small muted">Started {fmtDay(focus.created_at)} {fmtTime(focus.created_at)} · durable case {focus.id}</div>
              </div>
              <div className="timeline">
                {focus.steps.map((s: any) => (
                  <div key={s.id} className={`step ${s.status}`}>
                    <div className="ic">{ICON[s.status] ?? ""}</div>
                    <div>
                      <div className="name">
                        {s.name} <span className="tag">{TYPE_LABEL[s.type] || s.type}</span>
                        {s.status === "waiting" && <span className="tag warn">waiting</span>}
                        {s.status === "skipped" && <span className="tag">not needed</span>}
                        {s.retry_count > 0 && s.status === "completed" && <span className="tag warn">retried ×{s.retry_count}</span>}
                      </div>
                      {s.output?.summary && <div className="detail">{s.output.summary}</div>}
                      {!s.output?.summary && s.output?.message && <div className="detail">“{s.output.message}”</div>}
                      {s.error && <div className="detail" style={{ color: "var(--bad)" }}>{s.error}</div>}
                      {s.tool_executions.map((t: any) => (
                        <div key={t.id} className="tool">
                          <div className="row between">
                            <code>{t.tool}()</code>
                            <span className={`tag ${t.status === "succeeded" ? "ok" : "bad"}`}>
                              {t.status} · {t.mode === "mock" ? "simulated" : "live"}
                            </span>
                          </div>
                          {t.status === "failed" && <div className="small" style={{ color: "var(--bad)" }}>{t.result.error}</div>}
                          <details className="small">
                            <summary className="muted">Arguments and result</summary>
                            <pre className="json">{JSON.stringify({ arguments: t.arguments, result: t.result }, null, 2)}</pre>
                          </details>
                          {s.input?.system && t.status === "succeeded" && <div className="small muted">{s.input.system}{s.input.approved_by ? " · authorized by customer approval" : ""}</div>}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}

        {tab === "memory" && (
          <div className="stack">
            {entity && schema && (
              <div>
                <div className="eyebrow" style={{ marginBottom: 6 }}>{schema.label} profile · structured</div>
                <dl className="kv">
                  {schema.fields.map((f: any) =>
                    entity.attributes[f.key] !== undefined ? (
                      <div key={f.key} style={{ display: "contents" }}>
                        <dt>{f.label}</dt>
                        <dd>{String(entity.attributes[f.key])}</dd>
                      </div>
                    ) : null,
                  )}
                </dl>
              </div>
            )}
            <div className="row" style={{ marginTop: 6 }}>
              <input className="btn" style={{ flex: 1, minWidth: 0, textAlign: "left", fontWeight: 400 }} placeholder="Semantic search memory" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && search()} />
              <button className="btn small" onClick={search}>Search</button>
            </div>
            {results && (
              <div className="notice info">
                {results.length === 0 ? "No matches." : results.slice(0, 3).map((r) => <div key={r.id}>{r.score.toFixed(2)} · {r.content}</div>)}
              </div>
            )}
            <div className="row" style={{ gap: 6 }}>
              <select className="btn small" style={{ maxWidth: "40%", minWidth: 0 }} value={newType} onChange={(e) => setNewType(e.target.value)}>
                {(ctx.config?.memory_categories || []).map((c: any) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </select>
              <input className="btn" style={{ flex: 1, minWidth: 0, textAlign: "left", fontWeight: 400 }} placeholder="Add a fact the agent should know" value={newFact} onChange={(e) => setNewFact(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addMemory()} />
              <button className="btn small" onClick={addMemory}>Add</button>
            </div>
            <div className="eyebrow">Long-term memory · {snap?.memories?.length || 0} facts, scoped to {snap?.customer?.name}</div>
            {(rawSnap?.memories || []).map((m: any) => (
              <div key={m.id} className="memory">
                {editing === m.id ? (
                  <div className="stack">
                    {ctx.prospectActive && <div className="small muted">Editing the saved source fact; prospect branding is display-only.</div>}
                    <textarea rows={3} value={editText} onChange={(e) => setEditText(e.target.value)} />
                    <div className="row">
                      <button className="btn small primary" onClick={() => saveMemory(m.id)}>Save correction</button>
                      <button className="btn small ghost" onClick={() => setEditing("")}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div>{ctx.present(m.content)}</div>
                    <div className="src">
                      <span className="tag">{categories[m.type] || m.type}</span>
                      <span>{ctx.present(m.source)}</span>
                      <span>{fmtDay(m.updated_at)}</span>
                      <span className="conf" title={`Confidence ${Math.round(m.confidence * 100)}%`}><i style={{ width: `${m.confidence * 100}%` }} /></span>
                      <span style={{ flex: 1 }} />
                      <span className="row" style={{ gap: 2, flexWrap: "nowrap" }}>
                      <button className="btn small ghost" onClick={() => { setEditing(m.id); setEditText(m.content); }}>Correct</button>
                      <button className="btn small ghost danger" onClick={() => deleteMemory(m.id)}>Forget</button>
                      </span>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        )}

        {tab === "reasoning" && (
          <div className="stack">
            <div className="notice info">Concise decision summaries recorded with each reply — which policy or intent applied, which memories were used, and what was (not) done. Raw model reasoning is never shown.</div>
            {reasoning.length === 0 && <div className="empty">Send a message as the customer to see how the agent decides.</div>}
            {reasoning.map((m: any) => (
              <div key={m.id} className="memory">
                <div className="row between">
                  <span className={`tag ${m.meta.reasoning.intent === "safety_policy" ? "bad" : "info"}`}>{m.meta.reasoning.policy || m.meta.reasoning.intent}</span>
                  <span className="small muted">{fmtTime(m.timestamp)}</span>
                </div>
                <div style={{ marginTop: 4 }}>{m.meta.reasoning.summary}</div>
                {(m.meta.reasoning.memories_used || []).map((u: any, i: number) => (
                  <div key={i} className="small muted" style={{ marginTop: 3 }}>↳ {u.content} <i>({u.source})</i></div>
                ))}
                {m.meta.reasoning.memories_stored?.length > 0 && <div className="small" style={{ marginTop: 3, color: "var(--ok)" }}>Stored a new memory from this message</div>}
              </div>
            ))}
          </div>
        )}

        {tab === "records" && (
          <div className="stack">
            {!focus ? (
              <div className="empty">No case selected.</div>
            ) : (
              <>
                <div className="eyebrow">Simulated external records</div>
                {focus.external_records.length === 0 && <div className="small muted">None yet.</div>}
                {focus.external_records.map((r: any) => (
                  <div key={r.id} className="memory">
                    <div className="row between">
                      <b>{r.kind.replace(/_/g, " ")}</b>
                      <span className="tag">{r.status}</span>
                    </div>
                    <div className="small muted">{r.system}</div>
                    {r.data.confirmation && <div className="small">Confirmation {r.data.confirmation} · {r.data.label}</div>}
                    {r.data.documents && <div className="small">{r.data.documents.map((d: any) => d.title || d).join(", ")}</div>}
                    {r.data.message && <div className="small">“{r.data.message}”</div>}
                    {r.data.note && <div className="small">{r.data.note}</div>}
                  </div>
                ))}
                <div className="eyebrow">Approvals</div>
                {focus.approvals.length === 0 && <div className="small muted">None yet.</div>}
                {focus.approvals.map((a: any) => (
                  <div key={a.id} className="small">
                    <span className={`tag ${a.status === "approved" ? "ok" : a.status === "pending" ? "warn" : "bad"}`}>{a.status}</span> {a.action}
                    {a.decided_by && <span className="muted"> · {a.decided_by}</span>}
                  </div>
                ))}
                <div className="eyebrow">Audit log</div>
                <table className="table">
                  <tbody>
                    {focus.audit.map((a: any, i: number) => (
                      <tr key={i}>
                        <td className="muted" style={{ whiteSpace: "nowrap" }}>{fmtTime(a.timestamp)}</td>
                        <td>{a.actor}</td>
                        <td className="mono">{a.action}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
