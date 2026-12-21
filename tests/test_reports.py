import pytest

from app import service
from app.reports import build_report

RUB = 100


def test_report_matches_manual_calculation(conn):
    totals = build_report(conn)["totals"]

    assert totals["revenue"] == 6900 * RUB
    assert totals["cogs"] == 4000 * RUB
    assert totals["expenses"] == 1290 * RUB
    assert totals["profit"] == 1610 * RUB
    assert totals["margin"] == pytest.approx(1610 / 6900)


def test_profit_by_product_and_marketplace(conn):
    report = build_report(conn)

    assert {p["name"]: p["profit"] for p in report["products"]} == {
        "Товар А": 850 * RUB, "Товар Б": 760 * RUB}
    assert {m["name"]: m["profit"] for m in report["marketplaces"]} == {
        "Ozon": 1410 * RUB, "Wildberries": 200 * RUB}


def test_stock_value_and_reconciliation(conn):
    report = build_report(conn)

    assert {s["name"]: (s["qty"], s["value"]) for s in report["stock"]} == {
        "Товар А": (1, 1000 * RUB), "Товар Б": (3, 1800 * RUB)}
    check = report["reconciliation"]
    assert check["purchased"] == check["cogs"] + check["stock"] == 6800 * RUB


def test_period_filter_keeps_fifo_history(conn):
    """The WB sale costs 1000, not 800: the cheap lot was used before the period."""
    report = build_report(conn, "2026-12-06", "2026-12-06")

    assert report["totals"]["cogs"] == 1000 * RUB
    assert report["totals"]["profit"] == 200 * RUB
    assert report["totals"]["stock_value"] == (1000 + 3000) * RUB


def test_backdated_purchase_recalculates_past_sales(conn):
    service.add_purchase(conn, "2026-11-30", qty=1, unit_cost=500 * RUB, product_id=1)

    totals = build_report(conn)["totals"]
    # Product A now consumes 500 + 800 + 1000 instead of 800 + 1000 + 1000.
    assert totals["cogs"] == 3500 * RUB
    assert totals["profit"] == 2110 * RUB
    assert totals["stock_value"] == 3800 * RUB


def test_oversell_is_rejected_and_nothing_is_saved(conn):
    before = build_report(conn)

    with pytest.raises(service.BusinessError, match="Товар А"):
        service.add_sale(conn, "2026-12-08", marketplace_id=1, product_id=1, qty=2,
                         unit_price=1500 * RUB, expenses={"commission": 100})

    assert build_report(conn) == before


def test_backdated_sale_cannot_starve_a_later_one(conn):
    before = build_report(conn)

    with pytest.raises(service.BusinessError, match="06.12.2026"):
        service.add_sale(conn, "2026-12-04", marketplace_id=2, product_id=1, qty=2,
                         unit_price=1500 * RUB, expenses={})

    assert build_report(conn) == before


def test_empty_period_has_no_margin(conn):
    totals = build_report(conn, "2026-01-01", "2026-01-31")["totals"]

    assert totals["revenue"] == 0
    assert totals["margin"] is None
