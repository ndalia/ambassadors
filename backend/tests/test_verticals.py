from app.verticals import load_verticals


def test_all_verticals_load_and_cross_validate():
    verticals = load_verticals()
    assert {"veterinary", "homeownership", "senior_care", "insurance"} <= set(verticals)
    vet = verticals["veterinary"]
    assert {"post_visit_followup", "specialist_referral"} <= set(vet.workflows)
    for v in verticals.values():
        assert v.scenarios, v.id
        assert v.escalation, v.id


def test_vertical_config_endpoint_changes_schema(demo):
    vet = demo.c.get("/api/verticals/veterinary", headers=demo.user("veterinary", role="admin")).json()
    home = demo.c.get("/api/verticals/homeownership", headers=demo.user("homeownership", role="admin")).json()
    assert "pet" in vet["entity_schemas"] and "home" in home["entity_schemas"]
    assert set(vet["workflows"]) != set(home["workflows"])
