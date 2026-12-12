"""Commerce constants: the entitlement key, permission keys and money rules."""

from enum import Enum

#: Entitlement row key (``org.organisation_app.app_key``). A product in
#: ``entitlements.PRODUCTS`` (#3616) but in ``NO_API_KEY_PRODUCTS``, so it has no
#: API-key scopes (ADR-0029). Enabling Salesbus or Shop Keeper brings it. See
#: ``AGENTS.md``.
APP_KEY = "commerce"

#: The till app (ADR-0063). Its session may call the commerce routes, but only for an
#: organisation entitled to this app as well as to commerce (``dependencies.py``).
SHOPKEEPER_APP = "shopkeeper"
#: The van-sales app (ADR-0063, #2670). Its session may call the commerce routes the
#: same way, for an organisation entitled to this app, and the Salesbus routes only.
SALESBUS_APP = "salesbus"
#: Every app whose session the commerce routes admit.
COMMERCE_APPS = frozenset({SHOPKEEPER_APP, SALESBUS_APP})

SELL_KEY = "commerce.sell"
#: Read products, prices and units without selling (the Salesbus driver's key).
CATALOGUE_READ_KEY = "commerce.catalogue.read"
CATALOGUE_MANAGE_KEY = "commerce.catalogue.manage"
SETTINGS_MANAGE_KEY = "commerce.settings.manage"
#: Voiding a sale (recording its reversal). Selling uses ``SELL_KEY``.
SALES_VOID_KEY = "commerce.sales.void"

#: Money is an integer count of minor units (cents). The ceiling is 100 million
#: XCD, far above any single price, and keeps the value inside a BIGINT check.
MAX_AMOUNT_MINOR = 10_000_000_000

PRODUCT_NAME_MAX_LENGTH = 120

#: A sale (ADR-0063 section 4, MVP cut in #2667): at most this many lines, each at
#: most this quantity.
MAX_SALE_LINES = 100
MAX_LINE_QUANTITY = 10_000
#: Text printed on a receipt line: the product and unit name, or a custom amount's label.
LINE_DESCRIPTION_MAX_LENGTH = 200
#: Ceiling of one sale's total, one line's total and the cash given: 10 million XCD.
#: Lower than ``MAX_AMOUNT_MINOR`` (a price), so a typo cannot record an absurd sale.
MAX_SALE_AMOUNT_MINOR = 1_000_000_000
#: A void may carry a short reason ("wrong item", "customer changed mind").
VOID_REASON_MAX_LENGTH = 200

UNIT_NAME_MAX_LENGTH = 60
#: Base units in one unit of a product (a case of 24 singles is 24).
MAX_UNITS_PER_UNIT = 1_000_000
BARCODE_MAX_LENGTH = 32
BARCODE_MIN_LENGTH = 4
#: Digits and letters, dots and dashes: EAN/UPC codes and shop-made codes alike.
BARCODE_PATTERN = rf"^[0-9A-Za-z.\-]{{{BARCODE_MIN_LENGTH},{BARCODE_MAX_LENGTH}}}$"
FAVOURITE_POSITION_MAX = 999

#: VAT rates are basis points (10000 = 100%). Off by default (ADR-0063, section 3).
DEFAULT_STANDARD_RATE_BP = 1500
MAX_RATE_BP = 10000
REGISTRATION_NUMBER_MAX_LENGTH = 40


class Currency(str, Enum):
    """ISO codes the commerce money columns accept. XCD first (ADR-0063, section 3)."""

    XCD = "XCD"


class BaseUnit(str, Enum):
    """The unit a product is counted in. Quantities arrive with the stock slice."""

    EACH = "each"
    KILOGRAM = "kg"
    GRAM = "g"
    LITRE = "l"
    MILLILITRE = "ml"


class SaleKind(str, Enum):
    """A sale, or the void that reverses one (a reversal sale, never an edit)."""

    SALE = "sale"
    VOID = "void"
