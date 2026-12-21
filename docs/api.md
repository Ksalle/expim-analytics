# API прототипа

Все суммы — целые копейки. Даты — `YYYY-MM-DD`. Ошибка всегда имеет вид `{"detail": "текст на русском"}`:
400 — нарушено бизнес-правило, 422 — некорректные поля.

## GET /api/report?from=&to=
Обе границы необязательны и включаются в период. Если `from` позже `to` — 400.

```json
{
  "period": {"from": null, "to": null},
  "totals": {"revenue": 690000, "cogs": 400000, "commission": 69000, "logistics": 27000, "ads": 33000,
             "expenses": 129000, "profit": 161000, "margin": 0.2333, "stock_value": 280000},
  "products":     [{"id": 1, "name": "Товар А", "qty": 3, "revenue": 0, "cogs": 0, "commission": 0,
                    "logistics": 0, "ads": 0, "expenses": 0, "profit": 0, "margin": 0.0}],
  "marketplaces": [{"id": 1, "code": "ozon", "name": "Ozon", "...": "те же показатели, что в products"}],
  "sales": [{"id": 1, "date": "2026-12-05", "marketplace_id": 1, "marketplace": "Ozon",
             "product_id": 1, "product": "Товар А", "qty": 2, "unit_price": 150000,
             "revenue": 300000, "cogs": 180000, "commission": 30000, "logistics": 10000, "ads": 15000,
             "expenses": 55000, "profit": 65000, "margin": 0.2167,
             "lots": [{"purchase_id": 1, "date": "2026-12-01", "qty": 1, "unit_cost": 80000}]}],
  "purchases": [{"id": 1, "date": "2026-12-01", "product_id": 1, "product": "Товар А",
                 "qty": 1, "unit_cost": 80000, "total": 80000}],
  "stock": [{"product_id": 1, "name": "Товар А", "qty": 1, "value": 100000,
             "lots": [{"purchase_id": 2, "date": "2026-12-03", "qty": 1, "unit_cost": 100000}]}],
  "reconciliation": {"purchased": 680000, "cogs": 400000, "stock": 280000},
  "catalog": {"products": [{"id": 1, "name": "Товар А"}],
              "marketplaces": [{"id": 1, "code": "ozon", "name": "Ozon"}, {"id": 2, "code": "wb", "name": "Wildberries"}]}
}
```

- `margin` — доля от выручки, `null` при нулевой выручке.
- `products` и `marketplaces` содержат только строки с продажами в периоде, по убыванию прибыли.
- `sales` и `purchases` — операции внутри периода, новые сверху.
- `stock` и `reconciliation` — состояние на конец периода (по всей истории до `to` включительно). Товары с нулевым остатком не выводятся.
- `catalog` не зависит от периода.

## POST /api/purchases → 201 `{"id": n}`
`{date, qty, unit_cost, product_id}` или `{date, qty, unit_cost, new_product_name}` — ровно одно из двух.

## POST /api/sales → 201 `{"id": n}`
`{date, marketplace_id, product_id, qty, unit_price, commission, logistics, ads}` — расходы на всю продажу, по умолчанию 0.

## POST /api/reset → 200 `{"ok": true}`
Возвращает тестовые данные из задания.
