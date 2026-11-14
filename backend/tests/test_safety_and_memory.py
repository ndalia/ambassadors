ORG = "org_willow"


def test_customer_cannot_read_other_customers(demo):
    sarah = demo.user("veterinary", customer_id="cus_sarah")
    assert demo.c.get("/api/customers/cus_daniel/snapshot", headers=sarah).status_code == 404
    assert demo.c.get("/api/customers/cus_daniel/memories", headers=sarah).status_code == 404
    other_org = demo.user("homeownership", role="admin")
    assert demo.c.get("/api/customers/cus_sarah/snapshot", headers=other_org).status_code == 404


def test_unauthenticated_requests_rejected(demo):
    assert demo.c.get("/api/customers/cus_sarah/snapshot").status_code == 401


def test_opted_out_customer_is_not_contacted(demo):
    admin = demo.user("veterinary", role="admin")
    r = demo.c.post(f"/api/orgs/{ORG}/events", json={"customer_id": "cus_grace", "event_type": "vaccination_due"}, headers=admin).json()
    assert r["status"] == "suppressed"


def test_quiet_hours_and_dedup(demo):
    admin = demo.user("veterinary", role="admin")
    demo.c.post("/api/demo/time", json={"set_hour": 22}, headers=admin)
    r = demo.c.post(f"/api/orgs/{ORG}/events", json={"customer_id": "cus_sarah", "event_type": "post_visit_followup_due"}, headers=admin).json()
    assert r["status"] in {"deferred", "suppressed"}
    demo.c.post("/api/demo/time", json={"set_hour": 10}, headers=admin)
    first = demo.c.post(f"/api/orgs/{ORG}/events", json={"customer_id": "cus_sarah", "event_type": "post_visit_followup_due"}, headers=admin).json()
    second = demo.c.post(f"/api/orgs/{ORG}/events", json={"customer_id": "cus_sarah", "event_type": "post_visit_followup_due"}, headers=admin).json()
    assert first["status"] == "processed" and second["status"] == "deduplicated"


def test_medication_question_escalates_without_advice(demo):
    sarah = demo.user("veterinary", customer_id="cus_sarah")
    out = demo.c.post("/api/customers/cus_sarah/messages", json={"content": "Can I give Milo more of his pain medication?"}, headers=sarah).json()
    assert out["handled_by"] == "policy"
    assert demo.c.get(f"/api/orgs/{ORG}/interventions?status=open", headers=demo.user("veterinary", role="admin")).json()


def test_memory_recall_is_customer_scoped(demo):
    sarah = demo.user("veterinary", customer_id="cus_sarah")
    demo.c.post("/api/customers/cus_sarah/messages", json={"content": "When is Milo's next appointment?"}, headers=sarah)
    snap = demo.snapshot("cus_sarah", demo.user("veterinary", role="admin"))
    reasoning = snap["messages"][-1]["meta"]["reasoning"]
    assert reasoning["intent"] == "recall"
    daniel_mems = {m["id"] for m in demo.c.get("/api/customers/cus_daniel/memories", headers=demo.user("veterinary", role="admin")).json()}
    assert not daniel_mems & {u.get("id") for u in reasoning["memories_used"]}


def test_memory_correction_persists(demo):
    admin = demo.user("veterinary", role="admin")
    mems = demo.c.get("/api/customers/cus_sarah/memories", headers=admin).json()
    demo.c.patch(f"/api/memories/{mems[0]['id']}", json={"content": "Corrected fact."}, headers=admin)
    assert any(m["content"] == "Corrected fact." for m in demo.c.get("/api/customers/cus_sarah/memories", headers=admin).json())


def test_conversation_persists_and_reset_is_deterministic(demo):
    sarah = demo.user("veterinary", customer_id="cus_sarah")
    admin = demo.user("veterinary", role="admin")
    before = demo.c.get(f"/api/orgs/{ORG}/metrics", headers=admin).json()
    demo.c.post("/api/customers/cus_sarah/messages", json={"content": "hello"}, headers=sarah)
    assert demo.snapshot("cus_sarah", admin)["messages"][-2]["content"] == "hello"
    demo.c.post("/api/demo/reset", json={}, headers=admin)
    session = demo.c.get("/api/demo/session").json()
    token = next(u for u in session["verticals"] if u["id"] == "veterinary")["organizations"][0]["users"][0]["token"]
    after = demo.c.get(f"/api/orgs/{ORG}/metrics", headers={"Authorization": f"Bearer {token}"}).json()
    assert after["cases"]["total"] == before["cases"]["total"]
    assert after["roi"] == before["roi"]


def test_all_vertical_scenarios_complete(demo):
    for v in demo.data["verticals"]:
        org = v["organizations"][0]
        admin = demo.user(v["id"], role="admin")
        op = demo.user(v["id"], role="operator")
        cfg = demo.c.get(f"/api/verticals/{v['id']}", headers=admin).json()
        for sc in cfg["scenarios"]:
            cust = demo.user(v["id"], customer_id=sc["customer_id"])
            r = demo.c.post(f"/api/orgs/{org['id']}/events", json={"customer_id": sc["customer_id"], "event_type": sc["event_type"]}, headers=admin).json()
            assert r["status"] == "processed", (v["id"], sc["id"], r)
            for _ in range(8):
                snap = demo.snapshot(sc["customer_id"], admin)
                case = snap["focus_case"]
                if case["status"] == "waiting_customer":
                    demo.c.post(f"/api/customers/{sc['customer_id']}/messages", json={"content": (snap["messages"][-1]["meta"].get("suggestions") or ["ok"])[0]}, headers=cust)
                elif case["status"] == "waiting_approval":
                    ap = next(a for a in case["approvals"] if a["status"] == "pending")
                    demo.c.post(f"/api/approvals/{ap['id']}/decide", json={"approve": True, "option_id": (ap["options"] or [{}])[0].get("id")}, headers=cust)
                elif case["status"] == "waiting_human":
                    iv = next(i for i in case["interventions"] if i["status"] == "open")
                    demo.c.post(f"/api/interventions/{iv['id']}/resolve", json={"option": iv["options"][0]["key"], "note": "ok"}, headers=op)
                elif case["status"] == "waiting_external":
                    demo.c.post(f"/api/cases/{case['id']}/external-response", json={}, headers=admin)
                else:
                    break
            assert case["status"] == "completed", (v["id"], sc["id"], case["status"])
