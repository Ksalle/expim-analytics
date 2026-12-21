import pytest

from app import db


@pytest.fixture
def conn(tmp_path):
    """Fresh database seeded with the data from the assignment."""
    connection = db.connect(tmp_path / "test.db")
    db.init(connection)
    yield connection
    connection.close()
