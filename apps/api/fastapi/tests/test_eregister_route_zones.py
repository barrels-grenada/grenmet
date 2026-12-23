"""ADR-0025 audiences for eRegister. Only the existing unzoned operations may stay."""

from pathlib import Path

from src.config import settings
from src.main import app

AUDIT = Path(__file__).resolve().parents[4] / "docs/api/eregister-zone-audit.md"
PREFIX = f"{settings.API_V1_STR}/eregister"
ZONES = {"public", "me", "org", "admin"}
METHODS = {"get", "post", "put", "patch", "delete", "options", "head", "trace"}

# Method and path relative to PREFIX -> operation ID. Only remove entries here,
# once the deprecated alias has gone. A new method on an old path needs a zone too.
LEGACY = {
    "GET /awc-crosscheck": "eregisterListAwcCrosscheck",
    "GET /export": "eregisterExportRegisterObservations",
    "GET /gmspro/metar/latest": "eregisterGmsProLatestMetar",
    "GET /observations": "eregisterListRegisterObservations",
    "POST /observations": "eregisterCreateRegisterObservation",
    "POST /observations/review-day": "eregisterReviewRegisterDay",
    "POST /observations/validate-synop": "eregisterValidateSynopObservation",
    "POST /observations/{observation_id}/accept": "eregisterAcceptRegisterObservation",
    "POST /observations/{observation_id}/bufr-override": "eregisterOverrideRegisterObservationBufr",
    "POST /observations/{observation_id}/correct": "eregisterCorrectRegisterObservation",
    "POST /observations/{observation_id}/email": "eregisterEmailRegisterObservation",
    "POST /observations/{observation_id}/publish": "eregisterPublishRegisterObservation",
    "POST /observations/{observation_id}/reject": "eregisterRejectRegisterObservation",
    "POST /observations/{observation_id}/reopen": "eregisterReopenRegisterObservation",
    "POST /observations/{observation_id}/review": "eregisterReviewRegisterObservation",
    "GET /observations/{observation_id}/sends": "eregisterListObservationSends",
    "GET /stations": "eregisterListRegistryStations",
    "POST /stations": "eregisterAddStation",
    "GET /stations/{station_id}": "eregisterGetRegistryStation",
    "PATCH /stations/{station_id}": "eregisterEditStation",
    "PUT /stations/{station_id}/sending": "eregisterPutStationSending",
    "GET /stations/{station_id}/settings": "eregisterGetStationSettings",
    "PUT /stations/{station_id}/settings": "eregisterPutStationSettings",
    "GET /wmo-deliveries": "eregisterGetWmoDeliveries",
}

SPEC = app.openapi()
OPERATIONS = {
    (operation["operationId"], method.upper(), path): bool(
        operation.get("security", SPEC.get("security"))
    )
    for path, item in SPEC["paths"].items()
    if path == PREFIX or path.startswith(f"{PREFIX}/")
    for method, operation in item.items()
    if method in METHODS
}


def _unzoned() -> set[tuple[str, str]]:
    result = set()
    for operation_id, method, path in OPERATIONS:
        relative = path.removeprefix(PREFIX)
        if relative.removeprefix("/").partition("/")[0] not in ZONES:
            result.add((f"{method} {relative}", operation_id))
    return result


def test_every_eregister_operation_is_classified() -> None:
    documented = {}
    for line in AUDIT.read_text(encoding="utf-8").splitlines():
        if not line.startswith("| `"):
            continue
        operation_id, method, path, audience, access, disposition = (
            cell.strip().strip("`") for cell in line.strip("|").split("|")
        )
        key = (operation_id, method, path)
        assert key not in documented, f"Duplicate eRegister audit row: {key}"
        assert audience in ZONES | {"org or admin"}, line
        assert access, line
        assert disposition in {"Keep", "Migrate", "Review"}, line
        documented[key] = audience

    assert documented.keys() == OPERATIONS.keys(), "Update eregister-zone-audit.md"
    for key, authenticated in OPERATIONS.items():
        if key[0] == "eregisterUploadStationReadings":
            assert documented[key] == "public", key
            assert authenticated, key
        else:
            assert (documented[key] == "public") == (not authenticated), key


def test_new_eregister_routes_use_canonical_zones() -> None:
    new = _unzoned() - LEGACY.items()
    assert not new, f"Use {sorted(ZONES)} right after {PREFIX}: {sorted(new)}"


def test_migrated_entries_leave_the_inventory() -> None:
    stale = LEGACY.items() - _unzoned()
    assert not stale, f"Remove migrated operations from LEGACY: {sorted(stale)}"
