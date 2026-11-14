import os
import sys
import tempfile
from pathlib import Path

import pytest

_tmp = tempfile.mkdtemp(prefix="ambassadors-test-")
os.environ["DATABASE_URL"] = os.environ.get("TEST_DATABASE_URL") or f"sqlite:///{_tmp}/test.db"
os.environ["SYNC_WORKFLOWS"] = "1"
os.environ["LLM_PROVIDER"] = "deterministic"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.seed import reset_demo  # noqa: E402


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture()
def demo(client):
    reset_demo()
    session = client.get("/api/demo/session").json()

    class Demo:
        c = client
        data = session

        def org(self, vertical_id):
            return next(v for v in session["verticals"] if v["id"] == vertical_id)["organizations"][0]

        def user(self, vertical_id, *, role=None, customer_id=None):
            for u in self.org(vertical_id)["users"]:
                if (role and u["role"] == role) or (customer_id and u.get("customer_id") == customer_id):
                    return {"Authorization": f"Bearer {u['token']}"}
            raise KeyError(role or customer_id)

        def snapshot(self, customer_id, headers):
            return client.get(f"/api/customers/{customer_id}/snapshot", headers=headers).json()

    d = Demo()
    client.post("/api/demo/time", json={"set_hour": 10}, headers=d.user("veterinary", role="admin"))
    return d
