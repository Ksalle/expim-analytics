"""The browser demo must answer exactly like the HTTP API."""
import importlib
import json

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from pages import adapter

SALE = {"date": "2026-12-08", "marketplace_id": 2, "product_id": 2, "qty": 1,
        "unit_price": 130000, "commission": 13000, "logistics": 5000, "ads": 0}
PURCHASE = {"date": "2026-12-08", "product_id": 1, "qty": 1, "unit_cost": 100}


@pytest.fixture
def ask(tmp_path):
    """Send a request to both implementations, compare the answers and return the common one."""
    handle = importlib.reload(adapter).handle  # a fresh in-memory database
    with TestClient(create_app(tmp_path / "http.db")) as client:

        def ask_both(method, path, body=""):
            text = body if isinstance(body, str) else json.dumps(body)
            answer = json.loads(handle(method, path, text))
            response = client.request(method, "/" + path, content=text,
                                      headers={"Content-Type": "application/json"})
            assert answer == {"status": response.status_code, "body": response.json()}
            return answer["status"], answer["body"]

        yield ask_both


def test_scenario(ask):
    assert ask("GET", "api/report")[1]["totals"]["profit"] == 161000
    assert ask("POST", "api/sales", SALE)[0] == 201
    assert ask("GET", "api/report")[1]["totals"]["profit"] == 213000
    assert ask("POST", "api/purchases", {
        "date": "2026-12-09", "new_product_name": "Товар В", "qty": 2, "unit_cost": 5050})[0] == 201
    assert len(ask("GET", "api/report")[1]["purchases"]) == 4
    assert ask("POST", "api/reset") == (200, {"ok": True})
    assert ask("GET", "api/report")[1]["totals"]["profit"] == 161000


@pytest.mark.parametrize("query, status", [
    ("from=2026-12-05&to=2026-12-06", 200),
    ("from=2026-12-07", 200),
    ("to=2026-12-01", 200),
    ("unknown=1", 200),
    ("from=2026-12-01&from=2026-12-07", 200),
    ("from=2026-12-07&to=2026-12-01", 400),
    ("from=2026-02-30", 422),
    ("from=&to=20261201", 422),
])
def test_report_period(ask, query, status):
    assert ask("GET", f"api/report?{query}")[0] == status


@pytest.mark.parametrize("path, body, status", [
    ("api/sales", {**SALE, "qty": 1000}, 400),
    ("api/sales", {**SALE, "date": "2026-12-01"}, 400),
    ("api/sales", {**SALE, "product_id": 999}, 400),
    ("api/sales", {**SALE, "marketplace_id": 999}, 400),
    ("api/sales", {**SALE, "qty": 0, "ads": -1, "extra": 1}, 422),
    ("api/sales", {**SALE, "qty": "1", "unit_price": 1.0, "date": None}, 422),
    ("api/purchases", {**PURCHASE, "new_product_name": "Товар В"}, 400),
    ("api/purchases", {**PURCHASE, "product_id": None, "new_product_name": "товар а"}, 400),
    ("api/purchases", {**PURCHASE, "product_id": None, "new_product_name": "я" * 201}, 422),
    ("api/purchases", {**PURCHASE, "qty": 10**6, "date": "08.12.2026"}, 422),
    ("api/purchases", {}, 422),
    ("api/purchases", [], 422),
    ("api/purchases", "null", 422),
    ("api/purchases", "{broken", 422),
    ("api/purchases", "", 422),
])
def test_rejected_operation_changes_nothing(ask, path, body, status):
    before = ask("GET", "api/report")
    assert ask("POST", path, body)[0] == status
    assert ask("GET", "api/report") == before


def test_unknown_route(ask):
    assert ask("GET", "api/unknown") == (404, {"detail": "Not Found"})
