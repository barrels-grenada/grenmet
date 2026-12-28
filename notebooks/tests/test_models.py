"""Offline tests of the model downloads and readers.

Run from the repository root, with the notebooks environment:

    notebooks/.venv/bin/python -m unittest discover -s notebooks/tests
"""

import json
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from unittest import mock

import eccodes
import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "models"))
import model_downloads as md
import model_readers as mr

RUN = datetime(2026, 12, 27, 6)


def message(
    name: str = "tp", step: int = 24, value: float | None = None, first_lon: float = 180
) -> bytes:
    """A global 1-degree field; without ``value`` each point holds its longitude."""
    handle = eccodes.codes_grib_new_from_samples("regular_ll_sfc_grib2")
    longitudes = (first_lon + np.arange(360)) % 360
    for key, setting in (
        ("centre", "ecmf"),
        ("setLocalDefinition", 1),
        ("type", "fc"),
        ("Ni", 360),
        ("Nj", 181),
        ("latitudeOfFirstGridPointInDegrees", 90),
        ("latitudeOfLastGridPointInDegrees", -90),
        ("longitudeOfFirstGridPointInDegrees", first_lon),
        ("longitudeOfLastGridPointInDegrees", (first_lon + 359) % 360),
        ("iDirectionIncrementInDegrees", 1),
        ("jDirectionIncrementInDegrees", 1),
        ("dataDate", 20261227),
        ("dataTime", 600),
        ("shortName", name),
        ("stepRange", f"0-{step}" if name == "tp" else str(step)),
        ("bitsPerValue", 16),
    ):
        eccodes.codes_set(handle, key, setting)
    row = longitudes if value is None else np.full(360, value)
    eccodes.codes_set_values(handle, np.tile(row, 181).astype(float))
    data = eccodes.codes_get_message(handle)
    eccodes.codes_release(handle)
    return data


class Catalogue(unittest.TestCase):
    def test_every_model_has_files_for_all_four_runs(self) -> None:
        for model in md.CATALOGUE:
            for hour in md.RUN_HOURS:
                with self.subTest(model=model, hour=hour):
                    self.assertTrue(md.files_for(model, RUN.replace(hour=hour)))

    def test_file_names_are_unique_and_steps_match_the_short_ifs_runs(self) -> None:
        for model in md.CATALOGUE:
            for hour in md.RUN_HOURS:
                specs = md.files_for(model, RUN.replace(hour=hour), full=True)
                names = [spec.name for spec in specs]
                self.assertEqual(len(names), len(set(names)))
                if model in ("ecmwf_ifs", "ecmwf_ens") and hour in (6, 18):
                    self.assertLessEqual(max(max(s.steps) for s in specs), 144)

    def test_run_names(self) -> None:
        self.assertEqual(md.parse_run("2026-12-27_06Z"), RUN)
        self.assertEqual(md.parse_run("2026-12-27 06"), RUN)
        with self.assertRaises(ValueError):
            md.parse_run("2026-12-27 05")


class Index(unittest.TestCase):
    def test_noaa_takes_rain_since_the_start_once(self) -> None:
        text = (
            "1:0:d=2026122706:APCP:surface:18-24 hour acc fcst:\n"
            "2:100:d=2026122706:APCP:surface:0-1 day acc fcst:\n"
            "3:250:d=2026122706:TMP:2 m above ground:24 hour fcst:\n"
        )
        wanted = md._noaa_wanted({"APCP": md.GFS_SFC["APCP"]})
        lines, found = md.select(md.parse_index(text), wanted)
        self.assertEqual([(x["offset"], x["length"]) for x in lines], [(100, 150)])
        self.assertEqual(found, {"APCP"})
        twice = text.replace("18-24 hour", "0-3 hour").replace("0-1 day", "0-3 hour")
        self.assertEqual(len(md.select(md.parse_index(twice), wanted)[0]), 1)

    def test_ecmwf_parts_whose_offsets_start_again(self) -> None:
        entries = [
            {"type": kind, "param": "2t", "step": "6", "_offset": at, "_length": 10}
            for kind in ("em", "ep", "es")
            for at in (0, 10)
        ]
        text = "\n".join(json.dumps(entry) for entry in entries)
        offsets = [line["offset"] for line in md.parse_index(text)]
        self.assertEqual(offsets, [0, 10, 20, 30, 40, 50])
        plain = "\n".join(json.dumps(entry) for entry in entries[:2])
        self.assertEqual([x["offset"] for x in md.parse_index(plain)], [0, 10])

    def test_a_field_that_the_index_did_not_promise_is_refused(self) -> None:
        line = {"type": "fc", "param": "2t", "step": "24"}
        md.check_message(message("2t"), line)
        with self.assertRaises(ValueError):
            md.check_message(message("2t"), line | {"step": "30"})
        with self.assertRaises(ValueError):
            md.check_message(message("2t"), line | {"param": "2d"})


class Cut(unittest.TestCase):
    def test_keeps_the_right_columns_from_both_kinds_of_grid(self) -> None:
        for first_lon in (0, 180):
            handle = eccodes.codes_new_from_message(
                md.cut(message(first_lon=first_lon), (0, -85, 30, -15))
            )
            values = eccodes.codes_get_values(handle).reshape(31, 71)
            np.testing.assert_allclose(values[0], np.arange(275, 346), atol=0.01)
            self.assertEqual(
                eccodes.codes_get(handle, "latitudeOfFirstGridPointInDegrees"), 30
            )
            eccodes.codes_release(handle)


class Download(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.spec = md.FileSpec(
            "x.grib2",
            ("https://a", "https://b"),
            (24, 48),
            lambda _run, s: [f"f{s}"],
            {},
        )

    def fetch(self, answers) -> md.Report:
        with (
            mock.patch.object(md, "_fetch_remote", side_effect=answers),
            ThreadPoolExecutor(2) as pool,
        ):
            return md._download_file("m", RUN, self.spec, self.folder, None, pool)

    def test_saves_only_when_every_step_is_there(self) -> None:
        self.assertEqual(
            self.fetch([(b"a", 1, 1, set()), (b"b", 1, 1, set())]).status, "saved"
        )
        self.assertEqual((self.folder / "x.grib2").read_bytes(), b"ab")
        (self.folder / "x.grib2").unlink()
        report = self.fetch([(b"a", 1, 1, set()), md.NotPublishedError("f48")])
        self.assertEqual(report.status, "not published")
        self.assertEqual(list(self.folder.iterdir()), [])

    def test_moves_to_the_next_source_and_checks_the_length(self) -> None:
        def reply(status: int, content: bytes = b""):
            return mock.Mock(status_code=status, content=content)

        session = mock.Mock()
        with (
            mock.patch.object(md, "_session", return_value=session),
            mock.patch.object(md.time, "sleep"),
        ):
            session.get.side_effect = [reply(503), reply(206, b"abc")]
            self.assertEqual(md._get(("https://a", "https://b"), "f", (0, 2)), b"abc")
            session.get.side_effect = [reply(206, b"ab"), reply(206, b"abc")]
            self.assertEqual(md._get(("https://a", "https://b"), "f", (0, 2)), b"abc")
            session.get.side_effect = [reply(404), reply(404)]
            with self.assertRaises(md.NotPublishedError):
                md._get(("https://a", "https://b"), "f")
            session.get.side_effect = [reply(503)] * md.ATTEMPTS
            with self.assertRaises(ConnectionError):
                md._get(("https://a", "https://b"), "f")


class Readers(unittest.TestCase):
    def test_reads_tgpy_from_a_cut_file(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "x.grib2"
            path.write_bytes(
                md.cut(message("2t", 0), md.AREA) + md.cut(message("2t", 6), md.AREA)
            )
            table = mr.grib_to_df(path)
        self.assertEqual(list(table.columns), ["t2m"])
        self.assertEqual(table.index[1], pd.Timestamp("2026-12-27 12:00"))
        self.assertAlmostEqual(table["t2m"].iloc[0], 298, places=1)  # 62 W

    def test_rain_that_starts_again_every_six_hours(self) -> None:
        hours = pd.date_range("2026-12-27", periods=5, freq="3h")
        amounts = pd.Series([0.0, 1.0, 3.0, 2.0, 2.0], index=hours)
        self.assertEqual(mr.running_total(amounts).tolist(), [0, 1, 3, 5, 5])

    def test_daily_rain_chance_adds_the_six_hour_amounts(self) -> None:
        hours = range(6, 121, 6)
        members = pd.DataFrame(
            {1: 0.0003, 2: 0.0001}, index=pd.Index(hours), dtype=float
        )  # member 1: 1.2 mm a day, member 2: 0.4 mm
        with tempfile.TemporaryDirectory() as folder:
            (Path(folder) / "gefs_members_apcp_f006-f120_6h.grib2").touch()
            with mock.patch.object(mr, "_members", return_value=members):
                chance = mr.rain_probabilities(Path(folder))
        self.assertEqual(chance["tpg1"].tolist(), [0.5] * 5)
        self.assertEqual(chance["tpg5"].tolist(), [0.0] * 5)


if __name__ == "__main__":
    unittest.main()
