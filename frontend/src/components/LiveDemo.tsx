"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, fmtDay, fmtTime, post, STATUS_LABEL } from "@/lib/api";
import type { Ctx } from "./DemoApp";
import Inspector from "./Inspector";

export default function LiveDemo({ ctx, goOperator }: { ctx: Ctx; goOperator: () => void }) {
  const { org, config, adminToken, customerId, customerToken, toast } = ctx;
  const [snap, setSnap] = useState<any>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [scenarioId, setScenarioId] = useState<string>("");
  const [respectQuiet, setRespectQuiet] = useState(true);
  const [lastEvent, setLastEvent] = useState<any>(null);
  const msgsRef = useRef<HTMLDivElement>(null);
  const lastCount = useRef(0);

  const load = useCallback(() => {
    api(`/api/customers/${customerId}/snapshot`, adminToken).then(setSnap).catch(() => {});
  }, [customerId, adminToken]);

  useEffect(() => {
    setSnap(null);
    lastCount.current = 0;
    load();
    const id = window.setInterval(load, 1000);
    return () => window.clearInterval(id);
  }, [load]);

  useEffect(() => {
    const n = snap?.messages?.length || 0;
    if (n !== lastCount.current && msgsRef.current) {
      msgsRef.current.scrollTop = msgsRef.current.scrollHeight;
      lastCount.current = n;
    }
  }, [snap]);

  const scenarios = (config?.scenarios || []).filter((s: any) => s.customer_id === customerId);
  const allScenarios = config?.scenarios || [];
  const active = snap?.cases?.find((c: any) => !["completed", "cancelled"].includes(c.status));
  const focus = snap?.focus_case;
  const entity = snap?.entities?.[0];
  const agentName = org.branding.agent_name;

  const fire = async (eventType: string, sid?: string) => {
    if (sid) setScenarioId(sid);
    try {
      const r = await post(`/api/orgs/${org.id}/events`, adminToken, { customer_id: customerId, event_type: eventType, override_quiet_hours: !respectQuiet });
      setLastEvent(r);
      if (r.status !== "processed") toast(`Event ${r.status}: ${r.reason}`);
      load();
    } catch (e: any) {
      toast(e.message);
    }
  };

  const send = async (text: string) => {
    if (!text.trim() || sending) return;
    setSending(true);
    setDraft("");
    try {
      await post(`/api/customers/${customerId}/messages`, customerToken, { content: text });
      load();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setSending(false);
    }
  };

  const decide = async (approvalId: string, approve: boolean, optionId?: string) => {
    try {
      await post(`/api/approvals/${approvalId}/decide`, customerToken, { approve, option_id: optionId });
      load();
    } catch (e: any) {
      toast(e.message);
    }
  };

  const external = async () => {
    if (!focus) return;
    await post(`/api/cases/${focus.id}/external-response`, adminToken, {});
    load();
  };

  const setHour = async (hour: number) => {
    await post("/api/demo/time", adminToken, { set_hour: hour });
    ctx.refreshSession();
    toast(`Demo clock set to ${hour % 12 || 12}:00 ${hour < 12 ? "AM" : "PM"}`);
  };

  const lastMsg = snap?.messages?.[snap.messages.length - 1];
  const suggestions: string[] =
    (lastMsg?.sender === "agent" && lastMsg?.meta?.suggestions?.length ? lastMsg.meta.suggestions : null) || config?.default_suggestions || [];
  const nextStep = active?.steps?.find((s: any) => s.status === "running" || s.status === "pending");
  const working = active?.status === "running" && ["customer_message", "approval", "human_escalation"].includes(nextStep?.type);

  let lastDay = "";
  return (
    <div className="grid-live">
      <section className="stack">
        <div className="card">
          <div className="card-h">
            <h3>Demo scenarios</h3>
            <span className="tag gold">{ctx.vertical.name}</span>
          </div>
          <div className="card-b stack">
            {scenarios.length === 0 && <div className="muted small">No scripted scenario for this customer. Try {allScenarios[0] ? ctx.session.verticals.find((v: any) => v.id === ctx.vertical.id).organizations[0].users.find((u: any) => u.customer_id === allScenarios[0].customer_id)?.name : "another customer"}, or fire any event below.</div>}
            {scenarios.map((s: any) => (
              <div key={s.id} className={`scenario ${scenarioId === s.id ? "active" : ""}`}>
                <div className="row between">
                  <h4>{s.name}</h4>
                  <button className="btn small primary" onClick={() => fire(s.event_type, s.id)} disabled={!!active && active.workflow_type === (config?.events || []).find((e: any) => e.type === s.event_type)?.workflow}>
                    Start
                  </button>
                </div>
                <div className="small muted">{s.summary}</div>
                {scenarioId === s.id && (
                  <ol>
                    {s.talk_track.map((t: string, i: number) => (
                      <li key={i}>{t}</li>
                    ))}
                  </ol>
                )}
              </div>
            ))}
          </div>
        </div>
        <div className="card">
          <div className="card-h">
            <h3>Proactive events</h3>
            <span className="small muted">Simulated triggers</span>
          </div>
          <div className="card-b stack">
            {(config?.events || []).map((e: any) => (
              <button key={e.type} className="btn event-btn" onClick={() => fire(e.type)} title={e.description}>
                <span>{e.label}</span>
                <span className="muted small">Fire →</span>
              </button>
            ))}
            <label className="row small" style={{ gap: 6 }}>
              <input type="checkbox" checked={respectQuiet} onChange={(e) => setRespectQuiet(e.target.checked)} /> Respect quiet hours ({org.configuration.quiet_hours?.start}:00–{org.configuration.quiet_hours?.end}:00)
            </label>
            <div className="row wrap small">
              <span className="muted">Demo clock:</span>
              <button className="btn small" onClick={() => setHour(10)}>10 AM</button>
              <button className="btn small" onClick={() => setHour(22)}>10 PM</button>
            </div>
            {lastEvent && lastEvent.status !== "processed" && (
              <div className={`notice ${lastEvent.status === "deduplicated" ? "info" : "warn"}`}>
                <b>Event {lastEvent.status}.</b> {lastEvent.reason}
              </div>
            )}
            {snap?.customer?.consent_status !== "opted_in" && <div className="notice warn">{snap?.customer?.name} has opted out of proactive outreach — events will be suppressed.</div>}
          </div>
        </div>
        {active && (
          <div className="card" style={{ order: -1 }}>
            <div className="card-h">
              <h3>Active case</h3>
              <span className={`tag ${active.status === "waiting_human" ? "bad" : active.status.startsWith("waiting") ? "warn" : "info"}`}>{STATUS_LABEL[active.status] || active.status}</span>
            </div>
            <div className="card-b stack">
              <div className="small">{active.objective}</div>
              <div className="small muted">
                Step {Math.min((active.steps?.findIndex((s: any) => !["completed", "skipped", "rejected"].includes(s.status)) ?? -1) + 1 || active.progress.total, active.progress.total)} of {active.progress.total}
              </div>
              {active.status === "waiting_human" && (
                <button className="btn accent" onClick={goOperator}>
                  Open operator queue →
                </button>
              )}
              {active.status === "waiting_external" && (
                <button className="btn accent" onClick={external}>
                  Simulate external response
                </button>
              )}
              {active.status === "waiting_approval" && <div className="notice info">Waiting for {snap?.customer?.name.split(" ")[0]} to approve in the chat.</div>}
              {active.status === "waiting_customer" && <div className="notice info">Waiting for {snap?.customer?.name.split(" ")[0]} to reply.</div>}
            </div>
          </div>
        )}
      </section>

      <section>
        <div className="phone">
          <div className="phone-in">
            <div className="phone-head">
              <div className="avatar" style={{ background: org.branding.accent }}>
                {org.branding.logo_initials}
              </div>
              <div className="who">
                <b>{agentName && org.name.toLowerCase().startsWith(agentName.toLowerCase()) ? org.name : `${agentName} · ${org.name}`}</b>
                <span>{config?.agent?.role} for {snap?.customer?.name || "…"}</span>
              </div>
              <span className="tag">{snap?.conversation?.channel?.toUpperCase() || "SMS"}</span>
            </div>
            <div className="msgs" ref={msgsRef}>
              {!snap && <div className="empty">Loading conversation…</div>}
              {snap?.messages?.map((m: any) => {
                const day = fmtDay(m.timestamp);
                const sep = day !== lastDay;
                lastDay = day;
                const ap = m.meta?.approval;
                const hand = m.meta?.handoff;
                return (
                  <div key={m.id} style={{ display: "contents" }}>
                    {sep && <div className="daysep">{day}</div>}
                    <div className={`bubble ${m.sender} ${m.meta?.kind === "proactive" ? "proactive" : ""}`}>
                      {m.meta?.kind === "proactive" && (
                        <div style={{ marginBottom: 4 }}>
                          <span className="tag gold">Proactive</span>
                        </div>
                      )}
                      {m.content}
                      {ap && (
                        <div className="approval">
                          {ap.options.map((o: any) => (
                            <button key={o.id} className={`opt ${ap.selected?.id === o.id ? "chosen" : ""}`} disabled={ap.status !== "pending"} onClick={() => decide(ap.id, true, o.id)}>
                              <b>{o.label}</b>
                              {(o.provider || o.location) && <small>{[o.provider, o.location !== o.provider ? o.location : null, o.distance_miles ? `${o.distance_miles} mi` : null].filter(Boolean).join(" · ")}{o.recommended ? " · Recommended" : ""}</small>}
                            </button>
                          ))}
                          {ap.status === "pending" ? (
                            <button className="btn small ghost danger" onClick={() => decide(ap.id, false)}>
                              Not now
                            </button>
                          ) : (
                            <span className={`tag ${ap.status === "approved" ? "ok" : "bad"}`}>{ap.status === "approved" ? "Approved" : "Declined"}</span>
                          )}
                        </div>
                      )}
                      {hand && (
                        <div style={{ marginTop: 6 }}>
                          <span className={`tag ${hand.status === "open" ? "warn" : "ok"}`}>{hand.status === "open" ? `Handed to ${hand.role}` : `Reviewed by ${hand.by}`}</span>
                        </div>
                      )}
                      <div className="meta">{fmtTime(m.timestamp)}</div>
                    </div>
                  </div>
                );
              })}
              {working && (
                <div className="typing">
                  <i />
                  <i />
                  <i />
                </div>
              )}
            </div>
            {active?.status === "waiting_external" && (
              <div className="notice info row between" style={{ margin: "0 12px 8px" }}>
                <span className="small">Waiting on an outside system (simulated)</span>
                <button className="btn small primary" onClick={external}>Simulate external response</button>
              </div>
            )}
            <div className="suggest">
              {suggestions.slice(0, 3).map((s) => (
                <button key={s} onClick={() => send(s.replace(/Milo/g, entity?.attributes?.name || "Milo"))}>
                  {s.replace(/Milo/g, entity?.attributes?.name || "Milo")}
                </button>
              ))}
            </div>
            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault();
                send(draft);
              }}
            >
              <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={`Message as ${snap?.customer?.name?.split(" ")[0] || "customer"}…`} aria-label="Message" />
              <button type="submit" disabled={sending} aria-label="Send">
                ↑
              </button>
            </form>
          </div>
        </div>
      </section>

      <section>
        <Inspector ctx={ctx} snap={snap} reload={load} />
      </section>
    </div>
  );
}
