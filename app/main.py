"""HTTP API and static files. The contract is described in docs/api.md."""
import os
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Annotated, Iterator, Optional, Union

from fastapi import Depends, FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from app import db, service
from app.reports import build_report
from app.schemas import IsoDate, PurchaseIn, SaleIn, describe_errors

APP_DIR = Path(__file__).parent
DEFAULT_DB = APP_DIR.parent / "data" / "expim.db"


def create_app(db_path: Union[str, Path, None] = None) -> FastAPI:
    db_path = db_path or os.environ.get("EXPIM_DB") or DEFAULT_DB
    with closing(db.connect(db_path)) as conn:
        db.init(conn)

    app = FastAPI(title="EXPIM")

    def get_connection() -> Iterator[sqlite3.Connection]:
        with closing(db.connect(db_path)) as conn:
            yield conn

    Connection = Annotated[sqlite3.Connection, Depends(get_connection)]

    @app.exception_handler(service.BusinessError)
    def handle_business_error(request: Request, error: service.BusinessError) -> JSONResponse:
        return JSONResponse({"detail": str(error)}, status_code=400)

    @app.exception_handler(RequestValidationError)
    def handle_validation_error(request: Request, error: RequestValidationError) -> JSONResponse:
        return JSONResponse({"detail": describe_errors(error.errors())}, status_code=422)

    @app.get("/api/report")
    def get_report(conn: Connection,
                   date_from: Annotated[Optional[IsoDate], Query(alias="from")] = None,
                   date_to: Annotated[Optional[IsoDate], Query(alias="to")] = None) -> dict:
        return build_report(conn, date_from, date_to)

    @app.post("/api/purchases", status_code=201)
    def post_purchase(conn: Connection, purchase: PurchaseIn) -> dict:
        purchase_id = service.add_purchase(
            conn, purchase.date, purchase.qty, purchase.unit_cost,
            product_id=purchase.product_id, new_product_name=purchase.new_product_name)
        return {"id": purchase_id}

    @app.post("/api/sales", status_code=201)
    def post_sale(conn: Connection, sale: SaleIn) -> dict:
        sale_id = service.add_sale(
            conn, sale.date, sale.marketplace_id, sale.product_id, sale.qty, sale.unit_price,
            expenses={"commission": sale.commission, "logistics": sale.logistics, "ads": sale.ads})
        return {"id": sale_id}

    @app.post("/api/reset")
    def post_reset(conn: Connection) -> dict:
        db.reset(conn)
        return {"ok": True}

    # Mounted last: "/" would otherwise shadow the API routes.
    # check_dir=False lets the API work even without the frontend files.
    app.mount("/", StaticFiles(directory=APP_DIR / "static", html=True, check_dir=False))
    return app
