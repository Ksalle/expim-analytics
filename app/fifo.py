"""FIFO cost allocation: pure logic, no database access."""
from collections import deque
from typing import Iterable, List, NamedTuple, Tuple


class Lot(NamedTuple):
    id: int
    date: str
    qty: int


class Sale(NamedTuple):
    id: int
    date: str
    qty: int


class InsufficientStock(Exception):
    def __init__(self, sale: Sale, available: int):
        super().__init__(f"sale {sale.id}: required {sale.qty}, available {available}")
        self.sale = sale
        self.available = available


def allocate(lots: Iterable[Lot], sales: Iterable[Sale]) -> List[Tuple[int, int, int]]:
    """Match every sale with the oldest lots available on its date.

    Returns (sale_id, lot_id, qty) rows. ISO dates sort correctly as text.
    """
    incoming = deque(sorted(lots, key=lambda lot: (lot.date, lot.id)))
    in_stock = deque()  # lots with units left, oldest first
    allocations = []

    for sale in sorted(sales, key=lambda sale: (sale.date, sale.id)):
        while incoming and incoming[0].date <= sale.date:
            in_stock.append(incoming.popleft())

        available = sum(lot.qty for lot in in_stock)
        if available < sale.qty:
            raise InsufficientStock(sale, available)

        needed = sale.qty
        while needed:
            lot = in_stock.popleft()
            taken = min(needed, lot.qty)
            allocations.append((sale.id, lot.id, taken))
            needed -= taken
            if lot.qty > taken:
                in_stock.appendleft(lot._replace(qty=lot.qty - taken))

    return allocations
