"""SQLite connection, schema creation and test data."""
import json
import sqlite3
from pathlib import Path
from typing import Union

from app import service

APP_DIR = Path(__file__).parent

# Children before parents, so foreign keys hold while the tables are being cleared.
TABLES = ("fifo_allocation", "sale_return", "expense", "sale", "purchase",
          "marketplace_product", "marketplace", "product")


def connect(path: Union[str, Path]) -> sqlite3.Connection:
    """Open a database file, creating its folder if needed, or ":memory:"."""
    if path != ":memory:":
        Path(path).parent.mkdir(parents=True, exist_ok=True)
    # isolation_level=None: transactions are opened only by an explicit BEGIN.
    # check_same_thread=False: FastAPI may open, use and close a request's connection
    # in different worker threads, though never at the same time.
    conn = sqlite3.connect(str(path), isolation_level=None, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init(conn: sqlite3.Connection) -> None:
    """Create the schema and load test data, unless the database already exists."""
    if conn.execute("SELECT 1 FROM sqlite_master WHERE name = 'product'").fetchone():
        return
    schema = (APP_DIR / "schema.sql").read_text(encoding="utf-8")
    with conn:
        # BEGIN is part of the script because executescript() commits any open transaction.
        conn.executescript("BEGIN IMMEDIATE;\n" + schema)
        _load_seed(conn)


def reset(conn: sqlite3.Connection) -> None:
    """Replace all data with the test data."""
    with conn:
        conn.execute("BEGIN IMMEDIATE")
        for table in TABLES:
            conn.execute(f"DELETE FROM {table}")
        _load_seed(conn)


def _load_seed(conn: sqlite3.Connection) -> None:
    seed = json.loads((APP_DIR / "seed.json").read_text(encoding="utf-8"))
    conn.executemany("INSERT INTO product (id, name) VALUES (:id, :name)", seed["products"])
    conn.executemany("INSERT INTO marketplace (id, code, name) VALUES (:id, :code, :name)",
                     seed["marketplaces"])
    conn.executemany(
        "INSERT INTO marketplace_product (marketplace_id, external_id, product_id)"
        " VALUES (:marketplace_id, :external_id, :product_id)", seed["marketplace_products"])
    for purchase in seed["purchases"]:
        service.insert_purchase(conn, **purchase)
    for sale in seed["sales"]:
        service.insert_sale(conn, **sale)
    for product in seed["products"]:
        service.rebuild_fifo(conn, product["id"])
