-- Money is stored in kopecks (INTEGER), dates as ISO text (YYYY-MM-DD).

CREATE TABLE product (
    id   INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE
);

CREATE TABLE marketplace (
    id   INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL
);

-- One product has a different identifier on every marketplace.
CREATE TABLE marketplace_product (
    marketplace_id INTEGER NOT NULL REFERENCES marketplace(id),
    external_id    TEXT    NOT NULL,
    product_id     INTEGER NOT NULL REFERENCES product(id),
    PRIMARY KEY (marketplace_id, external_id)
);

-- Every purchase is a FIFO lot.
CREATE TABLE purchase (
    id            INTEGER PRIMARY KEY,
    purchase_date TEXT    NOT NULL,
    product_id    INTEGER NOT NULL REFERENCES product(id),
    qty           INTEGER NOT NULL CHECK (qty > 0),
    unit_cost     INTEGER NOT NULL CHECK (unit_cost >= 0)
);

-- external_id is the marketplace operation id; UNIQUE does not let an import store it twice.
-- Manually entered sales have NULL, which UNIQUE allows many times.
CREATE TABLE sale (
    id             INTEGER PRIMARY KEY,
    sale_date      TEXT    NOT NULL,
    marketplace_id INTEGER NOT NULL REFERENCES marketplace(id),
    product_id     INTEGER NOT NULL REFERENCES product(id),
    qty            INTEGER NOT NULL CHECK (qty > 0),
    unit_price     INTEGER NOT NULL CHECK (unit_price >= 0),
    external_id    TEXT,
    UNIQUE (marketplace_id, external_id)
);

-- Expense totals for the whole sale, not per unit.
CREATE TABLE expense (
    id      INTEGER PRIMARY KEY,
    sale_id INTEGER NOT NULL REFERENCES sale(id),
    kind    TEXT    NOT NULL CHECK (kind IN ('commission', 'logistics', 'ads')),
    amount  INTEGER NOT NULL CHECK (amount >= 0),
    UNIQUE (sale_id, kind)
);

-- Prepared for the next step: not used by the prototype reports yet.
CREATE TABLE sale_return (
    id            INTEGER PRIMARY KEY,
    sale_id       INTEGER NOT NULL REFERENCES sale(id),
    return_date   TEXT    NOT NULL,
    qty           INTEGER NOT NULL CHECK (qty > 0),
    refund_amount INTEGER NOT NULL CHECK (refund_amount >= 0),
    restocked     INTEGER NOT NULL CHECK (restocked IN (0, 1)),
    external_id   TEXT
);

-- Derived data: which lots each sale consumed. Rebuilt per product on any change.
CREATE TABLE fifo_allocation (
    sale_id     INTEGER NOT NULL REFERENCES sale(id),
    purchase_id INTEGER NOT NULL REFERENCES purchase(id),
    qty         INTEGER NOT NULL CHECK (qty > 0),
    PRIMARY KEY (sale_id, purchase_id)
);

CREATE INDEX idx_purchase_product_date ON purchase(product_id, purchase_date);
CREATE INDEX idx_sale_date ON sale(sale_date);
CREATE INDEX idx_sale_product_date ON sale(product_id, sale_date);
CREATE INDEX idx_allocation_purchase ON fifo_allocation(purchase_id);

-- The only definition of profit in the system; every report aggregates this view.
-- Costs and expenses are summed per sale before joining, otherwise rows would multiply.
CREATE VIEW sale_profit AS
SELECT s.id AS sale_id,
       s.sale_date,
       s.marketplace_id,
       s.product_id,
       s.qty,
       s.unit_price,
       s.qty * s.unit_price AS revenue,
       COALESCE(c.cogs, 0) AS cogs,
       COALESCE(e.commission, 0) AS commission,
       COALESCE(e.logistics, 0) AS logistics,
       COALESCE(e.ads, 0) AS ads,
       COALESCE(e.total, 0) AS expenses,
       s.qty * s.unit_price - COALESCE(c.cogs, 0) - COALESCE(e.total, 0) AS profit
FROM sale s
LEFT JOIN (
    SELECT a.sale_id, SUM(a.qty * p.unit_cost) AS cogs
    FROM fifo_allocation a
    JOIN purchase p ON p.id = a.purchase_id
    GROUP BY a.sale_id
) c ON c.sale_id = s.id
LEFT JOIN (
    SELECT sale_id,
           SUM(CASE WHEN kind = 'commission' THEN amount ELSE 0 END) AS commission,
           SUM(CASE WHEN kind = 'logistics' THEN amount ELSE 0 END) AS logistics,
           SUM(CASE WHEN kind = 'ads' THEN amount ELSE 0 END) AS ads,
           SUM(amount) AS total
    FROM expense
    GROUP BY sale_id
) e ON e.sale_id = s.id;
