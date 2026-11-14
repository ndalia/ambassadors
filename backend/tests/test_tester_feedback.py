ORG = "org_willow"
SARAH = "cus_sarah"


def _referral_to_external(demo, admin, sarah):
    demo.c.post(f"/api/orgs/{ORG}/events", json={"customer_id": SARAH, "event_type": "referral_pending"}, headers=admin)
    for _ in range(4):
        case = demo.snapshot(SARAH, admin)["focus_case"]
        if case["status"] != "waiting_approval":
            break
        ap = next(a for a in case["approvals"] if a["status"] == "pending")
        demo.c.post(f"/api/approvals/{ap['id']}/decide", json={"approve": True, "option_id": (ap["options"] or [{}])[0].get("id")}, headers=sarah)
    return demo.snapshot(SARAH, admin)["focus_case"]


def test_referral_requests_then_confirms_and_shares_only_required_records(demo):
    admin = demo.user("veterinary", role="admin")
    sarah = demo.user("veterinary", customer_id=SARAH)
    case = _referral_to_external(demo, admin, sarah)
    appt = next(r for r in case["external_records"] if r["kind"] == "appointment")
    assert appt["status"] == "requested"
    sent = next(r for r in case["external_records"] if r["kind"] == "document_submission")
    assert len(sent["data"]["documents"]) == 2
    assert "DACVIM" in appt["data"]["provider"]
    demo.c.post(f"/api/cases/{case['id']}/external-response", json={}, headers=admin)
    case = demo.snapshot(SARAH, admin)["focus_case"]
    assert case["status"] == "completed"
    assert next(r for r in case["external_records"] if r["kind"] == "appointment")["status"] == "confirmed"
    again = demo.c.post(f"/api/orgs/{ORG}/events", json={"customer_id": SARAH, "event_type": "referral_pending"}, headers=admin).json()
    assert again["status"] == "deduplicated"


def test_declined_records_consent_actually_notifies_clinic(demo):
    admin = demo.user("veterinary", role="admin")
    sarah = demo.user("veterinary", customer_id=SARAH)
    demo.c.post(f"/api/orgs/{ORG}/events", json={"customer_id": SARAH, "event_type": "referral_pending"}, headers=admin)
    out = demo.c.post(f"/api/customers/{SARAH}/messages", json={"content": "No thanks, not now"}, headers=sarah).json()
    assert out["handled_by"] == "approval"
    case = demo.snapshot(SARAH, admin)["focus_case"]
    assert case["status"] == "cancelled"
    assert any(r["kind"] == "notification" for r in case["external_records"])
    step = next(s for s in case["steps"] if s["key"] == "records_consent")
    assert "No thanks" in step["output"]["summary"]


def test_questions_are_not_stored_as_memories(demo):
    admin = demo.user("veterinary", role="admin")
    sarah = demo.user("veterinary", customer_id=SARAH)
    before = len(demo.snapshot(SARAH, admin)["memories"])
    demo.c.post(f"/api/customers/{SARAH}/messages", json={"content": "Remind me, what is Milo allergic to?"}, headers=sarah)
    demo.c.post(f"/api/customers/{SARAH}/messages", json={"content": "Does Milo get anxious at the vet?"}, headers=sarah)
    snap = demo.snapshot(SARAH, admin)
    assert len(snap["memories"]) == before
    assert "Sarah said" not in snap["messages"][-1]["content"]


def test_corrected_preferences_drive_slot_order_and_profile(demo):
    admin = demo.user("veterinary", role="admin")
    operator = demo.user("veterinary", role="operator")
    sarah = demo.user("veterinary", customer_id=SARAH)
    mems = demo.snapshot(SARAH, admin)["memories"]
    for m in mems:
        if m["type"] == "owner_preferences" and "first appointment" in m["content"]:
            demo.c.delete(f"/api/memories/{m['id']}", headers=admin)
        elif m["type"] == "owner_preferences":
            demo.c.patch(f"/api/memories/{m['id']}", json={"content": "Sarah prefers phone calls and late-afternoon appointments (after 3 PM); mornings no longer work."}, headers=admin)
    snap = demo.snapshot(SARAH, admin)
    milo = next(e for e in snap["entities"] if e["attributes"]["name"] == "Milo")
    assert milo["attributes"]["known_preferences"] == "None on file"
    demo.c.post(f"/api/orgs/{ORG}/events", json={"customer_id": SARAH, "event_type": "post_visit_followup_due"}, headers=admin)
    demo.c.post(f"/api/customers/{SARAH}/messages", json={"content": "He's eating but still seems uncomfortable."}, headers=sarah)
    iv = next(i for i in demo.snapshot(SARAH, admin)["focus_case"]["interventions"] if i["status"] == "open")
    demo.c.post(f"/api/interventions/{iv['id']}/resolve", json={"option": "recheck", "note": "", "learning": ""}, headers=operator)
    ask = demo.snapshot(SARAH, admin)["messages"][-1]
    assert ask["meta"]["approval"]["options"][0]["label"].endswith("3:30 PM")
    assert "afternoon times first" in ask["content"]
    assert "first appointment of the day" not in ask["content"]


def test_refill_request_starts_staff_review_not_clinical_policy(demo):
    admin = demo.user("veterinary", role="admin")
    sarah = demo.user("veterinary", customer_id=SARAH)
    out = demo.c.post(f"/api/customers/{SARAH}/messages", json={"content": "Can I get a refill of his carprofen?"}, headers=sarah).json()
    assert out == {"handled_by": "intent", "intent": "refill"}


def test_roi_uses_attribution_and_platform_fee(demo):
    admin = demo.user("veterinary", role="admin")
    m = demo.c.get(f"/api/orgs/{ORG}/metrics", headers=admin).json()
    a = m["assumptions"]
    assert "multiple" not in m["roi"]
    assert m["roi"]["revenue_influenced"] == round(m["appointments"] * a["appointment_value"] * a["booking_attribution"])
    assert m["roi"]["agent_cost"] >= a["platform_fee_per_month"]


def test_refill_review_gives_staff_medication_context_and_relays_note(demo):
    admin = demo.user("veterinary", role="admin")
    operator = demo.user("veterinary", role="operator")
    sarah = demo.user("veterinary", customer_id=SARAH)
    demo.c.post(f"/api/customers/{SARAH}/messages", json={"content": "Can I get a refill of his carprofen?"}, headers=sarah)
    case = demo.snapshot(SARAH, admin)["focus_case"]
    assert case["workflow_type"] == "medication_refill"
    iv = next(i for i in case["interventions"] if i["status"] == "open")
    assert "carprofen" in iv["issue"].lower()
    assert {o["key"] for o in iv["options"]} == {"approve", "decline"}
    demo.c.post(f"/api/interventions/{iv['id']}/resolve", json={"option": "approve", "note": "Give with food.", "learning": ""}, headers=operator)
    snap = demo.snapshot(SARAH, admin)
    assert snap["focus_case"]["status"] == "completed"
    assert "Give with food." in snap["messages"][-1]["content"]


def test_messages_keep_order_and_intro_names_the_enterprise(demo):
    for slug in ("insurance", "senior_care"):
        admin = demo.user(slug, role="admin")
        cust = next(u["customer_id"] for u in demo.org(slug)["users"] if u.get("customer_id"))
        headers = demo.user(slug, customer_id=cust)
        demo.c.post(f"/api/customers/{cust}/messages", json={"content": "Is this a real person?"}, headers=headers)
        demo.c.post(f"/api/customers/{cust}/messages", json={"content": "Thanks!"}, headers=headers)
        msgs = demo.snapshot(cust, admin)["messages"]
        texts = [m["content"] for m in msgs]
        intro = next(t for t in texts if t.startswith("I'm "))
        assert " from ." not in intro and "from " in intro
        assert texts.index("Is this a real person?") < texts.index(intro) < texts.index("Thanks!")
