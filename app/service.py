"""Write operations. Each one is a single transaction that also rebuilds FIFO."""
import sqlite3
from datetime import date
from typing import Dict, Optional

from app.fifo import InsufficientStock, Lot, Sale, allocate


class BusinessError(Exception):
    """A violated business rule. The message is shown to the user as is."""


def add_purchase(conn: sqlite3.Connection, purchase_date: str, qty: int, unit_cost: int,
                 product_id: Optional[int] = None, new_product_name: Optional[str] = None) -> int:
    if (product_id is None) == (new_product_name is None):
        raise BusinessError("Выберите товар из списка или введите название нового товара.")

    with conn:
        conn.execute("BEGIN IMMEDIATE")
        if product_id is None:
            product_id = _create_product(conn, new_product_name)
        else:
            _product_name(conn, product_id)
        purchase_id = insert_purchase(conn, purchase_date, product_id, qty, unit_cost)
        # A new lot can only add stock, so this never raises InsufficientStock.
        rebuild_fifo(conn, product_id)
    return purchase_id


def add_sale(conn: sqlite3.Connection, sale_date: str, marketplace_id: int, product_id: int,
             qty: int, unit_price: int, expenses: Dict[str, int]) -> int:
    with conn:
        conn.execute("BEGIN IMMEDIATE")
        product = _product_name(conn, product_id)
        if not conn.execute("SELECT 1 FROM marketplace WHERE id = ?", (marketplace_id,)).fetchone():
            raise BusinessError("Площадка не найдена. Обновите страницу и выберите её из списка.")
        sale_id = insert_sale(conn, sale_date, marketplace_id, product_id, qty, unit_price, expenses)
        try:
            rebuild_fifo(conn, product_id)
        except InsufficientStock as error:
            raise BusinessError(_shortage_message(product, sale_id, sale_date, error)) from error
    return sale_id


def insert_purchase(conn: sqlite3.Connection, purchase_date: str, product_id: int,
                    qty: int, unit_cost: int) -> int:
    return conn.execute(
        "INSERT INTO purchase (purchase_date, product_id, qty, unit_cost) VALUES (?, ?, ?, ?)",
        (purchase_date, product_id, qty, unit_cost),
    ).lastrowid


def insert_sale(conn: sqlite3.Connection, sale_date: str, marketplace_id: int, product_id: int,
                qty: int, unit_price: int, expenses: Dict[str, int]) -> int:
    sale_id = conn.execute(
        "INSERT INTO sale (sale_date, marketplace_id, product_id, qty, unit_price)"
        " VALUES (?, ?, ?, ?, ?)",
        (sale_date, marketplace_id, product_id, qty, unit_price),
    ).lastrowid
    conn.executemany(
        "INSERT INTO expense (sale_id, kind, amount) VALUES (?, ?, ?)",
        [(sale_id, kind, amount) for kind, amount in expenses.items()],
    )
    return sale_id


def rebuild_fifo(conn: sqlite3.Connection, product_id: int) -> None:
    """Recalculate the whole history of a product, so backdated operations are handled too."""
    lots = conn.execute(
        "SELECT id, purchase_date, qty FROM purchase WHERE product_id = ?", (product_id,))
    sales = conn.execute(
        "SELECT id, sale_date, qty FROM sale WHERE product_id = ?", (product_id,))
    allocations = allocate([Lot(*row) for row in lots], [Sale(*row) for row in sales])

    conn.execute(
        "DELETE FROM fifo_allocation WHERE sale_id IN (SELECT id FROM sale WHERE product_id = ?)",
        (product_id,))
    conn.executemany(
        "INSERT INTO fifo_allocation (sale_id, purchase_id, qty) VALUES (?, ?, ?)", allocations)


def _product_name(conn: sqlite3.Connection, product_id: int) -> str:
    row = conn.execute("SELECT name FROM product WHERE id = ?", (product_id,)).fetchone()
    if row is None:
        raise BusinessError("Товар не найден. Обновите страницу и выберите его из списка.")
    return row["name"]


def _create_product(conn: sqlite3.Connection, name: str) -> int:
    name = " ".join(name.split())  # also collapses double spaces inside
    if not name:
        raise BusinessError("Введите название нового товара.")
    # Compared in Python because SQLite lower() and NOCASE only handle ASCII letters.
    for row in conn.execute("SELECT name FROM product"):
        if row["name"].casefold() == name.casefold():
            raise BusinessError(f"«{row['name']}» уже есть в списке товаров.")
    return conn.execute("INSERT INTO product (name) VALUES (?)", (name,)).lastrowid


def _shortage_message(product: str, new_sale_id: int, new_sale_date: str,
                      error: InsufficientStock) -> str:
    sale = error.sale
    shortage = f"нужно {sale.qty} шт., доступно {error.available} шт."
    if sale.id == new_sale_id:
        return f"«{product}»: не хватает остатка на {_format_date(sale.date)}: {shortage}"
    return (f"«{product}»: из-за продажи от {_format_date(new_sale_date)} не хватит остатка "
            f"для уже проведённой продажи от {_format_date(sale.date)}: {shortage}")


def _format_date(iso_date: str) -> str:
    return date.fromisoformat(iso_date).strftime("%d.%m.%Y")
