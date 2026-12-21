import random

import pytest

from app.fifo import InsufficientStock, Lot, Sale, allocate


def test_sale_spanning_two_lots_uses_oldest_cost_first():
    lots = [Lot(1, "2026-12-01", 1), Lot(2, "2026-12-03", 3)]
    sales = [Sale(10, "2026-12-05", 2), Sale(11, "2026-12-06", 1)]

    assert allocate(lots, sales) == [(10, 1, 1), (10, 2, 1), (11, 2, 1)]


def test_input_order_does_not_matter():
    lots = [Lot(2, "2026-12-03", 3), Lot(1, "2026-12-01", 1)]
    sales = [Sale(11, "2026-12-06", 1), Sale(10, "2026-12-05", 2)]

    assert allocate(lots, sales) == [(10, 1, 1), (10, 2, 1), (11, 2, 1)]


def test_lot_received_after_the_sale_is_not_available():
    lots = [Lot(1, "2026-12-01", 1), Lot(2, "2026-12-10", 5)]

    with pytest.raises(InsufficientStock) as error:
        allocate(lots, [Sale(10, "2026-12-05", 2)])

    assert (error.value.sale.id, error.value.available) == (10, 1)


def test_lot_received_on_the_day_of_sale_is_available():
    assert allocate([Lot(1, "2026-12-05", 1)], [Sale(10, "2026-12-05", 1)]) == [(10, 1, 1)]


def allocate_unit_by_unit(lots, sales):
    """Slow but obvious FIFO: every unit is a separate item in the queue."""
    units = [lot for lot in sorted(lots, key=lambda lot: (lot.date, lot.id)) for _ in range(lot.qty)]
    result = {}
    for sale in sorted(sales, key=lambda sale: (sale.date, sale.id)):
        for _ in range(sale.qty):
            if not units or units[0].date > sale.date:
                return None
            key = (sale.id, units.pop(0).id)
            result[key] = result.get(key, 0) + 1
    return result


def test_matches_unit_by_unit_calculation_on_random_data():
    rng = random.Random(1)
    outcomes = {"allocated": 0, "rejected": 0}
    for _ in range(500):
        lots = [Lot(i, f"2026-12-{rng.randint(1, 28):02}", rng.randint(1, 6)) for i in range(6)]
        sales = [Sale(i, f"2026-12-{rng.randint(10, 31):02}", rng.randint(1, 4)) for i in range(4)]
        expected = allocate_unit_by_unit(lots, sales)
        if expected is None:
            outcomes["rejected"] += 1
            with pytest.raises(InsufficientStock):
                allocate(lots, sales)
        else:
            outcomes["allocated"] += 1
            assert {(sale, lot): qty for sale, lot, qty in allocate(lots, sales)} == expected
    assert min(outcomes.values()) > 50  # both branches were really exercised
