"""The browser counterpart of app/main.py: the same API over a function call instead of HTTP.

GitHub Pages cannot run Python, so this module runs in the visitor's browser through Pyodide.
It only routes requests: validation, calculations and SQL are the modules from app/.
"""
import json
from typing import Any, Dict, Optional, Tuple
from urllib.parse import parse_qsl, urlsplit

from pydantic import BaseModel, Field, ValidationError

from app import db, service
from app.reports import build_report
from app.schemas import IsoDate, PurchaseIn, SaleIn, describe_errors

# Lives as long as the page: a reload starts again from the test data.
conn = db.connect(":memory:")
db.init(conn)


class Period(BaseModel):
    date_from: Optional[IsoDate] = Field(None, alias="from")
    date_to: Optional[IsoDate] = Field(None, alias="to")


def handle(method: str, path: str, body_json: str = "") -> str:
    """Serve one request, for example ("GET", "api/report?from=2026-12-01").

    Returns the JSON text of {"status": ..., "body": ...}.
    """
    try:
        status, body = _dispatch(method, path, body_json)
    except service.BusinessError as error:
        status, body = 400, {"detail": str(error)}
    except ValidationError as error:
        status, body = 422, {"detail": describe_errors(error.errors())}
    except json.JSONDecodeError:
        status, body = 422, {"detail": describe_errors([{"type": "json_invalid", "loc": ()}])}
    return json.dumps({"status": status, "body": body}, ensure_ascii=False)


def _dispatch(method: str, path: str, body_json: str) -> Tuple[int, Dict[str, Any]]:
    url = urlsplit(path)
    route = (method, url.path.lstrip("/"))

    if route == ("GET", "api/report"):
        period = Period.model_validate(dict(parse_qsl(url.query, keep_blank_values=True)))
        return 200, build_report(conn, period.date_from, period.date_to)

    if route == ("POST", "api/purchases"):
        purchase = PurchaseIn.model_validate(json.loads(body_json))
        return 201, {"id": service.add_purchase(
            conn, purchase.date, purchase.qty, purchase.unit_cost,
            product_id=purchase.product_id, new_product_name=purchase.new_product_name)}

    if route == ("POST", "api/sales"):
        sale = SaleIn.model_validate(json.loads(body_json))
        return 201, {"id": service.add_sale(
            conn, sale.date, sale.marketplace_id, sale.product_id, sale.qty, sale.unit_price,
            expenses={"commission": sale.commission, "logistics": sale.logistics, "ads": sale.ads})}

    if route == ("POST", "api/reset"):
        db.reset(conn)
        return 200, {"ok": True}

    return 404, {"detail": "Not Found"}
