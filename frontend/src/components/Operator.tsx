"use client";

import { useCallback, useEffect, useState } from "react";
import { api, fmtDay, fmtTime, post } from "@/lib/api";
import type { Ctx } from "./DemoApp";

export default function Operator({ ctx, goLive }: { ctx: Ctx; goLive: () => void }) {
  const { org, adminToken, operator, toast } = ctx;
  const [rawItems, setItems] = useState<any[]>([]);
  const items = ctx.present(rawItems);
  const [selected, setSelected] = useState<string>("");
  const [option, setOption] = useState("");
  const [note, setNote] = useState("");
  const [learning, setLearning] = useState("");
  const [rawSuggestions, setSuggestions] = useState<any[]>([]);
  const suggestions = ctx.present(rawSuggestions);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api(`/api/orgs/${org.id}/interventions`, adminToken).then(setItems).catch(() => {});
    api(`/api/orgs/${org.id}/suggestions`, adminToken).then(setSuggestions).catch(() => {});
  }, [org.id, adminToken]);

  useEffect(() => {
    load();
    const id = window.setInterval(load, 2000);
    return () => window.clearInterval(id);
  }, [load]);

  const open = items.filter((i) => i.status === "open");
  const resolved = items.filter((i) => i.status !== "open").slice(0, 6);
  const current = items.find((i) => i.id === selected) || open[0];

  useEffect(() => {
    setOption("");
    setNote("");
    setLearning("");
  }, [current?.id]);

  const resolve = async () => {
    if (!current || !option) return;
    setBusy(true);
    try {
      await post(`/api/interventions/${current.id}/resolve`, operator.token, { option, note, learning });
      toast("Resolved — the agent is resuming the workflow");
      load();
      if (current.customer_id) ctx.setCustomerId(current.customer_id);
      void goLive;
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  const review = async (id: string, status: string) => {
    await post(`/api/suggestions/${id}/review`, adminToken, { status });
    load();
  };

  return (
    <div className="grid-op">
      <div className="stack">
        <div className="card">
          <div className="card-h">
            <h3>Needs a human · {open.length}</h3>
            <span className="small muted">Signed in as {operator.name}</span>
          </div>
          {open.length === 0 && <div className="empty">Queue is clear. Escalations from agents land here.</div>}
          {open.map((i) => (
            <div key={i.id} className={`qitem ${current?.id === i.id ? "active" : ""}`} onClick={() => setSelected(i.id)}>
              <div className="row between">
                <b>{i.customer_name}</b>
                <span className="tag bad">{i.policy.replace(/_/g, " ")}</span>
              </div>
              <div className="small muted">{i.objective}</div>
              <div className="small muted">{i.assigned_role} · {fmtTime(i.created_at)}</div>
            </div>
          ))}
        </div>
        {resolved.length > 0 && (
          <div className="card">
            <div className="card-h"><h3>Recently resolved</h3></div>
            {resolved.map((i) => (
              <div key={i.id} className={`qitem ${current?.id === i.id ? "active" : ""}`} onClick={() => setSelected(i.id)}>
                <div className="row between"><b>{i.customer_name}</b><span className="tag ok">resolved</span></div>
                <div className="small muted">{i.resolution}</div>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="stack">
        {current ? (
          <div className="card">
            <div className="card-h">
              <h3>{current.customer_name} · {current.context.entity}</h3>
              <span className="small muted">Case {current.case_id} · {fmtDay(current.created_at)} {fmtTime(current.created_at)}</span>
            </div>
            <div className="card-b stack">
              <div className="notice warn"><b>Why the agent escalated:</b> {current.issue}</div>
              <dl className="kv">
                {current.objective !== current.issue && <><dt>Objective</dt><dd>{current.objective}</dd></>}
                <dt>Policy</dt><dd>{current.policy.replace(/_/g, " ")} → {current.assigned_role}</dd>
                {current.context.guidance && (<><dt>Guidance</dt><dd>{current.context.guidance}</dd></>)}
              </dl>
              {current.context.relevant_memories?.length > 0 && (
                <div>
                  <div className="eyebrow" style={{ marginBottom: 4 }}>Context the agent gathered</div>
                  {current.context.relevant_memories.map((m: string, k: number) => <div key={k} className="small" style={{ marginBottom: 3 }}>• {m}</div>)}
                </div>
              )}
              {current.context.customer_followups?.length > 0 && (
                <div>
                  <div className="eyebrow" style={{ marginBottom: 4 }}>Customer follow-ups while waiting</div>
                  {current.context.customer_followups.map((m: string, k: number) => <div key={k} className="small">“{m}”</div>)}
                </div>
              )}
              {current.status === "open" ? (
                <>
                  <div className="eyebrow">Choose the next step — the agent coordinates it</div>
                  {current.options.map((o: any) => (
                    <label key={o.key} className={`radio ${option === o.key ? "on" : ""}`}>
                      <input type="radio" name="opt" checked={option === o.key} onChange={() => setOption(o.key)} />
                      <span>{o.label}</span>
                    </label>
                  ))}
                  <div className="field">
                    <label>Note for the record (relayed to the customer where the workflow does)</label>
                    <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional: a short note in your words for the customer and the record." />
                  </div>
                  <div className="field">
                    <label>Reusable learning (optional · goes to admin review, never auto-applied)</label>
                    <textarea rows={2} value={learning} onChange={(e) => setLearning(e.target.value)} placeholder="Optional: a rule the agent could reuse next time (an admin reviews it first)." />
                  </div>
                  <div className="row">
                    <button className="btn primary" disabled={!option || busy} onClick={resolve}>{busy ? "Resolving…" : `Resolve as ${operator.name}`}</button>
                    <span className="small muted">The agent resumes the same durable case.</span>
                  </div>
                </>
              ) : (
                <div className="notice ok"><b>Resolved:</b> {current.resolution}{current.learning && <div className="small">Learning captured: {current.learning}</div>}</div>
              )}
            </div>
          </div>
        ) : (
          <div className="card"><div className="empty">Select an escalation.</div></div>
        )}
        <div className="card">
          <div className="card-h"><h3>Procedural learnings · admin review</h3><span className="small muted">Captured from interventions</span></div>
          <div className="card-b stack">
            {suggestions.length === 0 && <div className="small muted">No learnings captured yet. Add one when resolving an escalation.</div>}
            {suggestions.map((s) => (
              <div key={s.id} className="memory">
                <div className="row between"><b>{s.title}</b><span className={`tag ${s.status === "approved" ? "ok" : s.status === "dismissed" ? "" : "warn"}`}>{s.status.replace("_", " ")}</span></div>
                <div className="small">{s.content}</div>
                {s.reviewed_by && <div className="small muted">Reviewed by {s.reviewed_by} (admin)</div>}
                {s.status === "pending_review" && (
                  <div className="row" style={{ marginTop: 6 }}>
                    <button className="btn small primary" onClick={() => review(s.id, "approved")}>Approve as admin</button>
                    <button className="btn small ghost" onClick={() => review(s.id, "dismissed")}>Dismiss</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
