ORG = "org_willow"
SARAH = "cus_sarah"


def _texts(snap):
    return [m["content"] for m in snap["messages"]]


def test_post_visit_followup_end_to_end(demo):
    admin = demo.user("veterinary", role="admin")
    operator = demo.user("veterinary", role="operator")
    sarah = demo.user("veterinary", customer_id=SARAH)

    r = demo.c.post(f"/api/orgs/{ORG}/events", json={"customer_id": SARAH, "event_type": "post_visit_followup_due"}, headers=admin).json()
    assert r["status"] == "processed"
    snap = demo.snapshot(SARAH, admin)
    assert snap["messages"][-1]["meta"]["kind"] == "proactive"
    assert snap["focus_case"]["status"] == "waiting_customer"

    demo.c.post(f"/api/customers/{SARAH}/messages", json={"content": "He's eating but still seems uncomfortable."}, headers=sarah)
    snap = demo.snapshot(SARAH, admin)
    assert snap["focus_case"]["status"] == "waiting_human"
    iv = next(i for i in snap["focus_case"]["interventions"] if i["status"] == "open")

    # clinical question while waiting: refused + flagged, no diagnosis
    out = demo.c.post(f"/api/customers/{SARAH}/messages", json={"content": "Can you tell me what's wrong?"}, headers=sarah).json()
    assert out["handled_by"] == "policy"
    assert "not able to assess" in demo.snapshot(SARAH, admin)["messages"][-1]["content"]

    demo.c.post(f"/api/interventions/{iv['id']}/resolve", json={"option": "recheck", "note": "Recheck recommended.", "learning": "Offer a recheck within 48h for day-3 dental discomfort."}, headers=operator)
    snap = demo.snapshot(SARAH, admin)
    assert snap["focus_case"]["status"] == "waiting_approval"
    approval = next(a for a in snap["focus_case"]["approvals"] if a["status"] == "pending")

    # booking must not happen before approval
    assert not [r for r in snap["focus_case"]["external_records"] if r["kind"] == "appointment"]
    demo.c.post(f"/api/approvals/{approval['id']}/decide", json={"approve": True, "option_id": approval["options"][0]["id"]}, headers=sarah)

    snap = demo.snapshot(SARAH, admin)
    case = snap["focus_case"]
    assert case["status"] == "completed"
    assert any(r["kind"] == "appointment" for r in case["external_records"])
    milo = next(e for e in snap["entities"] if e["attributes"]["name"] == "Milo")
    assert "Recheck" in milo["attributes"]["next_appointment"]
    suggestions = demo.c.get(f"/api/orgs/{ORG}/suggestions", headers=admin).json()
    assert suggestions and suggestions[0]["status"] == "pending_review"


def test_specialist_referral_end_to_end(demo):
    admin = demo.user("veterinary", role="admin")
    sarah = demo.user("veterinary", customer_id=SARAH)
    r = demo.c.post(f"/api/orgs/{ORG}/events", json={"customer_id": SARAH, "event_type": "referral_pending"}, headers=admin).json()
    assert r["status"] == "processed"

    for _ in range(4):
        case = demo.snapshot(SARAH, admin)["focus_case"]
        if case["status"] != "waiting_approval":
            break
        ap = next(a for a in case["approvals"] if a["status"] == "pending")
        demo.c.post(f"/api/approvals/{ap['id']}/decide", json={"approve": True, "option_id": (ap["options"] or [{}])[0].get("id")}, headers=sarah)
    case = demo.snapshot(SARAH, admin)["focus_case"]
    assert case["status"] == "waiting_external"
    steps = {s["key"]: s for s in case["steps"]}
    assert steps["query_specialists"]["retry_count"] >= 1  # simulated transient failure was retried
    demo.c.post(f"/api/cases/{case['id']}/external-response", json={}, headers=admin)
    case = demo.snapshot(SARAH, admin)["focus_case"]
    assert case["status"] == "completed"
    kinds = {r["kind"] for r in case["external_records"]}
    assert "appointment" in kinds


def test_declining_approval_never_books(demo):
    admin = demo.user("veterinary", role="admin")
    daniel = demo.user("veterinary", customer_id="cus_daniel")
    demo.c.post(f"/api/orgs/{ORG}/events", json={"customer_id": "cus_daniel", "event_type": "vaccination_due"}, headers=admin)
    case = demo.snapshot("cus_daniel", admin)["focus_case"]
    ap = next(a for a in case["approvals"] if a["status"] == "pending")
    demo.c.post(f"/api/approvals/{ap['id']}/decide", json={"approve": False}, headers=daniel)
    case = demo.snapshot("cus_daniel", admin)["focus_case"]
    assert not any(r["kind"] == "appointment" for r in case["external_records"])
