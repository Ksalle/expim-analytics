"""Management report: revenue, costs and profit are aggregated from the sale_profit view."""
import sqlite3
from collections import defaultdict
from typing import Any, Dict, List, Optional

from app.service import BusinessError

IN_PERIOD = """
    (:date_from IS NULL OR v.sale_date >= :date_from)
    AND (:date_to IS NULL OR v.sale_date <= :date_to)
"""

METRICS = """
    COALESCE(SUM(v.revenue), 0)    AS revenue,
    COALESCE(SUM(v.cogs), 0)       AS cogs,
    COALESCE(SUM(v.commission), 0) AS commission,
    COALESCE(SUM(v.logistics), 0)  AS logistics,
    COALESCE(SUM(v.ads), 0)        AS ads,
    COALESCE(SUM(v.expenses), 0)   AS expenses,
    COALESCE(SUM(v.profit), 0)     AS profit
"""

TOTALS_SQL = f"SELECT {METRICS} FROM sale_profit v WHERE {IN_PERIOD}"

BY_PRODUCT_SQL = f"""
    SELECT p.id, p.name, SUM(v.qty) AS qty, {METRICS}
    FROM sale_profit v
    JOIN product p ON p.id = v.product_id
    WHERE {IN_PERIOD}
    GROUP BY p.id
    ORDER BY SUM(v.profit) DESC, p.id
"""

BY_MARKETPLACE_SQL = f"""
    SELECT m.id, m.code, m.name, SUM(v.qty) AS qty, {METRICS}
    FROM sale_profit v
    JOIN marketplace m ON m.id = v.marketplace_id
    WHERE {IN_PERIOD}
    GROUP BY m.id
    ORDER BY SUM(v.profit) DESC, m.id
"""

SALES_SQL = f"""
    SELECT v.sale_id AS id, v.sale_date AS date,
           v.marketplace_id, m.name AS marketplace,
           v.product_id, p.name AS product,
           v.qty, v.unit_price, v.revenue, v.cogs,
           v.commission, v.logistics, v.ads, v.expenses, v.profit
    FROM sale_profit v
    JOIN marketplace m ON m.id = v.marketplace_id
    JOIN product p ON p.id = v.product_id
    WHERE {IN_PERIOD}
    ORDER BY v.sale_date DESC, v.sale_id DESC
"""

SALE_LOTS_SQL = f"""
    SELECT a.sale_id, l.id AS purchase_id, l.purchase_date AS date, a.qty, l.unit_cost
    FROM fifo_allocation a
    JOIN sale v ON v.id = a.sale_id
    JOIN purchase l ON l.id = a.purchase_id
    WHERE {IN_PERIOD}
    ORDER BY l.purchase_date, l.id
"""

PURCHASES_SQL = """
    SELECT l.id, l.purchase_date AS date, l.product_id, p.name AS product,
           l.qty, l.unit_cost, l.qty * l.unit_cost AS total
    FROM purchase l
    JOIN product p ON p.id = l.product_id
    WHERE (:date_from IS NULL OR l.purchase_date >= :date_from)
      AND (:date_to IS NULL OR l.purchase_date <= :date_to)
    ORDER BY l.purchase_date DESC, l.id DESC
"""

# What was left of every lot at the end of the period. The start date is ignored on purpose:
# stock is a balance accumulated over the whole history, not a turnover.
STOCK_LOTS_SQL = """
    SELECT l.product_id, p.name, l.id AS purchase_id, l.purchase_date AS date,
           l.qty - COALESCE(used.qty, 0) AS qty, l.unit_cost
    FROM purchase l
    JOIN product p ON p.id = l.product_id
    LEFT JOIN (
        SELECT a.purchase_id, SUM(a.qty) AS qty
        FROM fifo_allocation a
        JOIN sale s ON s.id = a.sale_id
        WHERE :date_to IS NULL OR s.sale_date <= :date_to
        GROUP BY a.purchase_id
    ) used ON used.purchase_id = l.id
    WHERE (:date_to IS NULL OR l.purchase_date <= :date_to)
      AND l.qty > COALESCE(used.qty, 0)
    ORDER BY l.product_id, l.purchase_date, l.id
"""

# Computed independently of the stock lots above: purchased must equal cogs + stock.
RECONCILIATION_SQL = """
    SELECT (SELECT COALESCE(SUM(qty * unit_cost), 0) FROM purchase
            WHERE :date_to IS NULL OR purchase_date <= :date_to) AS purchased,
           (SELECT COALESCE(SUM(cogs), 0) FROM sale_profit
            WHERE :date_to IS NULL OR sale_date <= :date_to) AS cogs
"""


def build_report(conn: sqlite3.Connection, date_from: Optional[str] = None,
                 date_to: Optional[str] = None) -> Dict[str, Any]:
    if date_from and date_to and date_from > date_to:
        raise BusinessError("Начало периода не может быть позже его конца.")
    params = {"date_from": date_from, "date_to": date_to}

    def fetch(sql: str) -> List[Dict[str, Any]]:
        return [dict(row) for row in conn.execute(sql, params)]

    # One read transaction: a write between the queries cannot make the parts disagree.
    with conn:
        conn.execute("BEGIN")
        totals = fetch(TOTALS_SQL)[0]
        products = fetch(BY_PRODUCT_SQL)
        marketplaces = fetch(BY_MARKETPLACE_SQL)
        sales = fetch(SALES_SQL)
        sale_lots = fetch(SALE_LOTS_SQL)
        purchases = fetch(PURCHASES_SQL)
        stock_lots = fetch(STOCK_LOTS_SQL)
        reconciliation = fetch(RECONCILIATION_SQL)[0]
        catalog = {
            "products": fetch("SELECT id, name FROM product ORDER BY id"),
            "marketplaces": fetch("SELECT id, code, name FROM marketplace ORDER BY id"),
        }

    for row in [totals, *products, *marketplaces, *sales]:
        row["margin"] = row["profit"] / row["revenue"] if row["revenue"] else None

    lots_by_sale = defaultdict(list)
    for lot in sale_lots:
        lots_by_sale[lot.pop("sale_id")].append(lot)
    for sale in sales:
        sale["lots"] = lots_by_sale[sale["id"]]

    stock = _group_stock(stock_lots)
    stock_value = sum(item["value"] for item in stock)
    totals["stock_value"] = reconciliation["stock"] = stock_value

    return {
        "period": {"from": date_from, "to": date_to},
        "totals": totals,
        "products": products,
        "marketplaces": marketplaces,
        "sales": sales,
        "purchases": purchases,
        "stock": stock,
        "reconciliation": reconciliation,
        "catalog": catalog,
    }


def _group_stock(lots: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    stock = {}
    for lot in lots:
        product_id, name = lot.pop("product_id"), lot.pop("name")
        item = stock.setdefault(
            product_id, {"product_id": product_id, "name": name, "qty": 0, "value": 0, "lots": []})
        item["qty"] += lot["qty"]
        item["value"] += lot["qty"] * lot["unit_cost"]
        item["lots"].append(lot)
    return list(stock.values())
