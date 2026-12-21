"""Request validation. Independent of FastAPI, so the models also work without HTTP."""
from datetime import date
from typing import Annotated, Any, Dict, Iterable, Optional

from pydantic import AfterValidator, BaseModel, ConfigDict, Field

# With these limits one operation is at most 10^15 kopecks,
# so thousands of the largest ones still fit SQLite's 64-bit integers.
MAX_QTY = 100_000
MAX_KOPECKS = 10_000_000_000  # 100 million rubles
MAX_ID = 2**63 - 1


def _check_iso_date(value: str) -> str:
    try:
        # Newer Python versions also parse forms like 20261205, which would break text sorting.
        if date.fromisoformat(value).isoformat() == value:
            return value
    except ValueError:
        pass
    raise ValueError("нужна существующая дата в формате ГГГГ-ММ-ДД")


# strict: 1.0, "1" and true are not accepted as integers.
Id = Annotated[int, Field(strict=True, gt=0, le=MAX_ID)]
Qty = Annotated[int, Field(strict=True, gt=0, le=MAX_QTY)]
Kopecks = Annotated[int, Field(strict=True, ge=0, le=MAX_KOPECKS)]
ProductName = Annotated[str, Field(max_length=200)]
IsoDate = Annotated[str, AfterValidator(_check_iso_date)]


class PurchaseIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    date: IsoDate
    qty: Qty
    unit_cost: Kopecks
    product_id: Optional[Id] = None
    new_product_name: Optional[ProductName] = None


class SaleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    date: IsoDate
    marketplace_id: Id
    product_id: Id
    qty: Qty
    unit_price: Kopecks
    commission: Kopecks = 0
    logistics: Kopecks = 0
    ads: Kopecks = 0


FIELD_LABELS = {
    "date": "Дата", "from": "Начало периода", "to": "Конец периода",
    "product_id": "Товар", "new_product_name": "Название товара", "marketplace_id": "Площадка",
    "qty": "Количество", "unit_cost": "Цена закупки", "unit_price": "Цена продажи",
    "commission": "Комиссия", "logistics": "Логистика", "ads": "Реклама",
}

ERROR_MESSAGES = {
    "missing": "обязательное поле",
    "int_type": "нужно целое число",
    "greater_than": "должно быть больше нуля",
    "greater_than_equal": "не может быть меньше нуля",
    "less_than_equal": "слишком большое значение",
    "string_too_long": "слишком длинное значение",
    "extra_forbidden": "неизвестное поле",
}


def describe_errors(errors: Iterable[Dict[str, Any]]) -> str:
    """Turn the list from ValidationError.errors() into one message for the user."""
    return "; ".join(_describe(error) for error in errors)


def _describe(error: Dict[str, Any]) -> str:
    # Pydantic locates a field as ("qty",), FastAPI as ("body", "qty");
    # () and ("body",) mean that the payload as a whole is wrong.
    field = error["loc"][-1] if error["loc"] else "body"
    if field == "body" or error["type"] == "json_invalid":
        return "Запрос должен быть корректным JSON-объектом"
    if error["type"] == "value_error":
        message = str(error["ctx"]["error"])
    else:
        message = ERROR_MESSAGES.get(error["type"], "некорректное значение")
    return f"{FIELD_LABELS.get(field, field)}: {message}"
