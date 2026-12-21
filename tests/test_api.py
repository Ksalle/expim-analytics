import pytest
from fastapi.testclient import TestClient

from app.main import create_app


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(tmp_path / "api.db")) as test_client:
        yield test_client


def test_new_sale_updates_report(client):
    response = client.post("/api/sales", json={
        "date": "2026-12-08", "marketplace_id": 2, "product_id": 2, "qty": 1,
        "unit_price": 130000, "commission": 13000, "logistics": 5000, "ads": 0})

    assert response.status_code == 201
    # 1300 revenue - 600 cost - 180 expenses = 520 on top of 1610.
    assert client.get("/api/report").json()["totals"]["profit"] == 213000


def test_purchase_can_create_a_product(client):
    response = client.post("/api/purchases", json={
        "date": "2026-12-08", "new_product_name": "Товар В", "qty": 2, "unit_cost": 5050})

    assert response.status_code == 201
    stock = {s["name"]: s["value"] for s in client.get("/api/report").json()["stock"]}
    assert stock["Товар В"] == 10100


@pytest.mark.parametrize("change", [
    {"qty": 0}, {"qty": 1.5}, {"unit_cost": -1}, {"date": "2026-02-30"},
    {"product_id": 999}, {"product_id": None},
    {"product_id": None, "new_product_name": "  "},
    {"product_id": None, "new_product_name": "товар а"},
    {"product_id": None, "new_product_name": "Товар  А"},
])
def test_invalid_purchase_is_rejected(client, change):
    payload = {"date": "2026-12-08", "product_id": 1, "qty": 1, "unit_cost": 100, **change}

    assert client.post("/api/purchases", json=payload).status_code in (400, 422)
    assert len(client.get("/api/report").json()["purchases"]) == 3


def test_reversed_period_is_rejected(client):
    assert client.get("/api/report?from=2026-12-07&to=2026-12-01").status_code == 400


def test_reset_restores_seed(client):
    client.post("/api/purchases", json={
        "date": "2026-12-08", "product_id": 1, "qty": 1, "unit_cost": 100})
    client.post("/api/reset")

    assert len(client.get("/api/report").json()["purchases"]) == 3
