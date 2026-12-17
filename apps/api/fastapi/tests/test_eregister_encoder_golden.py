"""The encoders' stored output is byte-identical across the encoders move (#3003).

Fingerprints (SHA-256) of the TAC, the WIS2 CSV, the stored BUFR record (its
``record_sha256`` digest) and the stored IWXXM XML for fixed observations, taken on the
tree before ``encoders/`` existed. A change here means the stored records, and with them
every ``record_sha256`` override, changed: do not update a value without saying why.
"""

import hashlib
from datetime import UTC, datetime
from typing import Any

import pytest

from src.eregister import derive, encodings
from src.eregister.encoders import bufr, encode

OBSERVED = datetime(2026, 3, 30, 12, 0, tzinfo=UTC)

STATION_78958 = derive.PressureSettings(
    total_correction_hpa=0.0,
    qfe_offset_hpa=0.3,
    sea_level_offset_hpa=1.0,
    qnh_offset_hpa=0.1,
)
# A dry, calm hour: 25.4 C air, 21.3 C dew point, MSL 1016.3 hPa, 5 km.
CALM = {
    "report_type": "AAXX",
    "day": "30",
    "time_utc": "12",
    "station_id": "78958",
    "wind_indicator": "4",
    "precip_indicator": "1",
    "station_wx_indicator": "1",
    "visibility": "50",
    "total_cloud": "0",
    "wind_dir": "00",
    "wind_speed": "00",
    "air_temp": "254",
    "dew_point": "213",
    "station_pressure": "0153",
    "msl_pressure": "0163",
    "present_wx": "00",
    "source": "eregister-workbook",
}
BODIES: dict[str, dict[str, Any]] = {
    "calm_clear": CALM,
    "gusty_rain": {
        **CALM,
        "wind_dir": "24",
        "wind_speed": "15",
        "wind_gust": "25",
        "present_wx": "63",
        "visibility": "40",
        "precip_amount": "012",
        "precip_period": "1",
        "total_cloud": "6",
        "s3_layer1_amount": "6",
        "s3_layer1_form": "9",
        "s3_layer1_height": "10",
        "air_temp": "228",
        "dew_point": "198",
    },
    "haze_no_cloud": {
        **CALM,
        "present_wx": "05",
        "visibility": "50",
        "air_temp": "271",
    },
    "variable_wind": {**CALM, "wind_dir": "99", "wind_speed": "04", "present_wx": "51"},
}


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def fingerprint(name: str) -> dict[str, str]:
    body = BODIES[name]
    workbook, decoded = encodings.decode_row(body, STATION_78958)
    row = encode.wis2_row(workbook, decoded, OBSERVED, bufr.wis2box_settings)
    record = encodings.bufr_record_for_row(
        body=body, station=STATION_78958, observed_at=OBSERVED
    )
    stored = encodings.iwxxm_record_for_row(
        body=body,
        station=STATION_78958,
        observed_at=OBSERVED,
        aerodrome_icao="TGPY",
        correction=False,
    )
    return {
        "tac": _sha(encode.synop_tac(workbook)),
        "csv": _sha(encode.wis2_csv(row)),
        "bufr_record_sha256": bufr.record_digest(record),
        "iwxxm_xml": _sha(stored["xml"] or ""),
    }


EXPECTED: dict[str, dict[str, str]] = {
    "calm_clear": {
        "tac": "d8718e4ddb6cfee36a3c6fe34c89082a55ecb8e0824b7bde152bf4c0cb849ba1",
        "csv": "4f131403bbbc836750c9ee1e3e71c179daa9b4df7f001794ce2c12ebe71729ac",
        "bufr_record_sha256": "0da42c18073cff509af2b0eef25ed5fca5f9b6af78f0035c5a8741b8d39058de",
        "iwxxm_xml": "814e4a6974d2accb324b2a412edc399627b280bc8d1dfb7991916b0887f0a2e0",
    },
    "gusty_rain": {
        "tac": "0ab678c2be4432e54688b2143da453f91d76a953fb3f3243d74673e97f342b28",
        "csv": "1890632ad94fe307552a74ba89e725b22959c87a1a3b4f805f089e2bdf62760b",
        "bufr_record_sha256": "27998a5ce2ec28ebb7077243f7b0ffd671fc45dceb79bff152c6fd11c6b6e819",
        "iwxxm_xml": "670b7bb0ee2484db380c3379a5cc20f8b4b890db7bac0af868a2ec21a5c064f2",
    },
    "haze_no_cloud": {
        "tac": "115f9c87512732b8ba72f8745ed26f8f7b667931ccc5962c93e46e49cfed0320",
        "csv": "e7f1175c5c334d7d87d62ffa314212842debc9a74220b55d0ea3560ebe8d0804",
        "bufr_record_sha256": "9f70c776648e4aa58184d0897af315b620f33851e5a05d9719bc94c2029fc827",
        "iwxxm_xml": "6df896d7d3cabd5ffe154253ba1b4f9befc92d5dbec59b6cc4b8867184ab1c9f",
    },
    "variable_wind": {
        "tac": "382c5da4e175856ad69bba583b78d92fe2180fed0b2fa0f70cde0eb14386f4f8",
        "csv": "68572906293a23c218415fb46a3dad4c80a7b4460d7587bb9626695d43b4d00d",
        "bufr_record_sha256": "52386f2a46d95dd9982e16a884662ebf6ed04aaae2d5b4c24b49efb24cc18ba8",
        "iwxxm_xml": "3d2c420212391f5146976d235a4dcb2d9e367ff12b1acfb580d0272333280322",
    },
}


@pytest.mark.parametrize("name", sorted(BODIES))
def test_stored_encoder_output_is_unchanged(name: str) -> None:
    assert fingerprint(name) == EXPECTED[name]
