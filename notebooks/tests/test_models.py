"""Offline tests of the model downloads and readers.

Run from the repository root, with the notebooks environment:

    notebooks/.venv/bin/python -m unittest discover -s notebooks/tests
"""

import json
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest import mock

import eccodes
import numpy as np
import pandas as pd
from netCDF4 import Dataset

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


def read(data: bytes) -> tuple[dict, np.ndarray]:
    """Grid and values of one message."""
    handle = eccodes.codes_new_from_message(data)
    keys = (
        "Ni",
        "Nj",
        "latitudeOfFirstGridPointInDegrees",
        "jDirectionIncrementInDegrees",
    )
    grid = {key: eccodes.codes_get(handle, key) for key in keys}
    values = eccodes.codes_get_values(handle)
    eccodes.codes_release(handle)
    return grid, values


class Catalogue(unittest.TestCase):
    def test_every_main_model_has_files_for_all_four_runs(self) -> None:
        for model in md.GROUPS["main"]:
            for hour in md.RUN_HOURS:
                with self.subTest(model=model, hour=hour):
                    self.assertTrue(md.files_for(model, RUN.replace(hour=hour)))

    def test_file_names_are_unique_and_steps_match_the_short_ifs_runs(self) -> None:
        for model in set(md.CATALOGUE) - set(md.BY_STORM):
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

    def test_groups_and_names_can_be_mixed(self) -> None:
        self.assertEqual(
            md.choose_models(["dust", "noaa_gfs", "cams_dust"]),
            [*md.GROUPS["dust"], "noaa_gfs"],
        )
        with self.assertRaises(ValueError):
            md.choose_models("nothing")

    def test_every_source_is_named(self) -> None:
        self.assertTrue(all(row["source"] for row in md.coverage()))

    def test_paths_of_sources_with_one_file_per_field(self) -> None:
        run = datetime(2026, 12, 28, 12)
        for model, step, expected in (
            (
                "dwd_icon",
                6,
                "icon/p/T_2M/r/2026-12-28T12%3A00/s/PT006H00M.grib2",
            ),
            (
                "ukmo_global",
                24,
                "global-deterministic-10km/20261228T1200Z/20261229T1200Z-PT0024H00M-"
                "temperature_at_screen_level.nc",
            ),
            (
                "canada_gdps",
                6,
                "20261228/WXO-DD/model_gdps/15km/12/006/"
                "20261228T12Z_MSC_GDPS_AirTemp_AGL-2m_LatLon0.15_PT006H.grib2",
            ),
        ):
            with self.subTest(model=model):
                self.assertEqual(
                    md.files_for(model, run)[0].urls(run, step)[0], expected
                )

    def test_months_ahead_go_over_the_new_year(self) -> None:
        run = datetime(2026, 12, 28, 6)
        monthly, *_, series = md.files_for("noaa_cfs", run)
        self.assertEqual(
            monthly.urls(run, 1),
            [
                "cfs.20261228/06/monthly_grib_01/"
                "flxf.01.2026122806.202701.avrg.grib.grb2"
            ],
        )
        self.assertEqual(md._month(run, -12), "202512")
        index = md.parse_index(
            "1:0:d=2026122806:PRATE:surface:1080 hour fcst:\n"
            "2:50:d=2026122806:PRATE:surface:1086 hour fcst:\n"
        )
        lines, _ = md.select(index, series.wanted)
        self.assertEqual([line["offset"] for line in lines], [0])

    def test_seasonal_models_come_once_a_month(self) -> None:
        with mock.patch.object(
            md, "_exists", side_effect=lambda _, path: "/2027" not in path
        ):
            runs = md.recent_runs("noaa_nmme", 2, datetime(2027, 1, 3, tzinfo=UTC))
        self.assertEqual(runs, [datetime(2026, 12, 8), datetime(2026, 11, 8)])
        self.assertEqual(
            md.files_for("noaa_nmme", runs[0])[0].urls(runs[0], 0),
            ["ENSMEAN/2026120800/NMME.prate.202612.ENSMEAN.anom.nc"],
        )

    def test_a_maximum_is_not_asked_for_at_the_start(self) -> None:
        spec = md.files_for("dwd_icon", RUN)[0]
        self.assertFalse(any("VMAX_10M" in path for path in spec.urls(RUN, 0)))
        self.assertTrue(any("VMAX_10M" in path for path in spec.urls(RUN, 6)))


class Storms(unittest.TestCase):
    def setUp(self) -> None:
        md.storms.cache_clear()
        self.addCleanup(md.storms.cache_clear)

    def test_takes_atlantic_storms_from_both_lists(self) -> None:
        folder = "hfsa/20261227/06/"
        listing = "".join(
            f"<Key>{folder}{storm}.2026122706.hfsa.x</Key>"
            for storm in ("95l", "95l", "96p")
        )
        with mock.patch.object(md, "_get", return_value=listing.encode()):
            self.assertEqual(md.storms("noaa_hafs", RUN), ("95l",))
        page = (
            '<a href="aal012026.dat.gz">aal012026.dat.gz</a> 2026-06-18 02:48 1K\n'
            '<a href="aal952026.dat.gz">aal952026.dat.gz</a> 2026-12-27 18:30 9K\n'
            '<a href="aep952026.dat.gz">aep952026.dat.gz</a> 2026-12-27 18:30 9K\n'
        )
        with mock.patch.object(md, "_get", return_value=page.encode()):
            names = [spec.name for spec in md.files_for("nhc_tracks", RUN)]
        self.assertEqual(names, ["aal952026.dat.gz", "bal952026.dat"])

    def test_no_storm_is_not_an_error(self) -> None:
        with mock.patch.object(md, "_get", return_value=b"<none/>"):
            self.assertEqual(md.recent_runs("noaa_hafs", 1, RUN), [])

    def test_reads_a_track(self) -> None:
        line = "AL, 01, 2026070100, 03, OFCL, 012, 120N, 608W, 45, 1000, XX, 34\n"
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "x.atcf"
            path.write_text(line + line.replace(" 34", " 50"))
            track = mr.read_track(path)
        self.assertEqual(len(track), 1)
        self.assertEqual(track[["lat", "lon"]].iloc[0].tolist(), [12.0, -60.8])
        self.assertAlmostEqual(track["km from TGPY"].iloc[0], 107, delta=2)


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

    def test_a_grid_that_runs_from_south_to_north(self) -> None:
        """The Canadian files start at the South Pole."""
        handle = eccodes.codes_new_from_message(message())
        for key, value in (
            ("latitudeOfFirstGridPointInDegrees", -90),
            ("latitudeOfLastGridPointInDegrees", 90),
            ("jScansPositively", 1),
        ):
            eccodes.codes_set(handle, key, value)
        rows = np.repeat(np.arange(-90.0, 91.0), 360)  # each point holds its latitude
        eccodes.codes_set_values(handle, rows)
        part = eccodes.codes_new_from_message(
            md.cut(eccodes.codes_get_message(handle), (0, -85, 30, -15))
        )
        values = eccodes.codes_get_values(part).reshape(31, 71)
        np.testing.assert_allclose(values[:, 0], np.arange(30, -1, -1), atol=0.01)

    def test_a_regional_grid_keeps_only_what_it_shares(self) -> None:
        caribbean = md.cut(message(first_lon=180), (5, -70, 20, -50))
        part = eccodes.codes_new_from_message(md.cut(caribbean, (0, -60, 12, -15)))
        values = eccodes.codes_get_values(part).reshape(8, 11)
        np.testing.assert_allclose(values[0], np.arange(300, 311), atol=0.01)
        with self.assertRaises(ValueError):
            md.cut(caribbean, (40, -60, 50, -15))

    def test_two_fields_in_one_message_are_both_kept(self) -> None:
        first, second = message("2t", value=1), message("2t", value=2)
        # Section 1 follows the 16-byte start; the second field needs 3 to 7 only.
        skip = 16 + int.from_bytes(second[16:20], "big")
        while second[skip + 4] < 3:
            skip += int.from_bytes(second[skip : skip + 4], "big")
        body = first[16:-4] + second[skip:]
        both = first[:8] + (16 + len(body)).to_bytes(8, "big") + body
        fields = md.split_fields(both)
        self.assertEqual([read(field)[1].mean() for field in fields], [1, 2])
        self.assertEqual(md.split_fields(first), [first])

    def test_a_gaussian_grid_becomes_regular(self) -> None:
        handle = eccodes.codes_grib_new_from_samples("regular_gg_pl_grib2")
        lats = eccodes.codes_get_array(handle, "latitudes")
        eccodes.codes_set(handle, "bitsPerValue", 16)
        eccodes.codes_set_values(handle, lats)
        data = md.cut(eccodes.codes_get_message(handle), md.AREA)
        eccodes.codes_release(handle)
        grid, values = read(data)
        rows = values.reshape(grid["Nj"], grid["Ni"])[:, 0]
        first = grid["latitudeOfFirstGridPointInDegrees"]
        step = grid["jDirectionIncrementInDegrees"]
        expected = first - step * np.arange(grid["Nj"])
        np.testing.assert_allclose(rows, expected, atol=0.01)


class Convert(unittest.TestCase):
    AREA = (11.0, -63.0, 13.0, -60.0)

    def test_triangles_go_to_the_nearest_grid_point(self) -> None:
        lats, lons = (
            axis.ravel()
            for axis in np.meshgrid(
                np.arange(10, 14.01, 0.25), np.arange(-64, -58.99, 0.25), indexing="ij"
            )
        )

        def triangles(values: np.ndarray) -> bytes:
            handle = eccodes.codes_grib_new_from_samples("GRIB2")
            eccodes.codes_set(handle, "gridType", "unstructured_grid")
            eccodes.codes_set(handle, "shortName", "2t")
            eccodes.codes_set_values(handle, values)
            return eccodes.codes_get_message(handle)

        centres = {"CLAT": triangles(lats), "CLON": triangles(lons)}
        spec = md.CATALOGUE["dwd_aicon"][0]
        path = spec.urls(RUN, 6)[0]
        md._nearest_cells.cache_clear()
        self.addCleanup(md._nearest_cells.cache_clear)
        with mock.patch.object(
            md, "_get", side_effect=lambda _hosts, p: centres[p.split("/")[2]]
        ):
            result = eccodes.codes_new_from_message(
                md._from_triangles(triangles(lats * 10), spec, path, self.AREA)
            )
        values = eccodes.codes_get_values(result).reshape(9, 13)
        np.testing.assert_allclose(values[:, 0], np.arange(130, 109, -2.5), atol=0.01)
        # The whole globe goes on a regular grid too, for the readers.
        field = triangles(lats * 10)
        with mock.patch.object(
            md,
            "_get",
            side_effect=lambda _hosts, p: centres.get(p.split("/")[2], field),
        ):
            data, *_ = md._fetch_part(spec, RUN, 6, next(iter(spec.parts)), None)
        grid, _ = read(data)
        self.assertEqual((grid["Ni"], grid["Nj"]), (1441, 721))

    def test_met_office_members_become_messages(self) -> None:
        file = Dataset("x.nc", "w", memory=1024)
        file.createDimension("realization", 2)
        file.createDimension("latitude", 4)
        file.createDimension("longitude", 6)
        file.createDimension("bnds", 2)
        file.createVariable("latitude", "f4", ("latitude",))[:] = [
            10.5,
            11.5,
            12.5,
            13.5,
        ]
        file.createVariable("longitude", "f4", ("longitude",))[:] = np.arange(-64, -58)
        file.createVariable("forecast_period", "i4")[...] = 7200
        file.createVariable("forecast_period_bnds", "i4", ("bnds",))[:] = [3600, 7200]
        rain = file.createVariable(
            "rain", "f4", ("realization", "latitude", "longitude")
        )
        rain.units = "m"
        rain[:] = np.array([0.001, 0.002])[:, None, None]
        rain[:, 2, :] *= 3  # the northern row inside the area
        messages = md._from_netcdf(bytes(file.close()), "tp", RUN, self.AREA)
        self.assertEqual(len(messages), 2)
        handle = eccodes.codes_new_from_message(messages[1])
        self.assertEqual(eccodes.codes_get(handle, "stepRange"), "1-2")
        self.assertEqual(eccodes.codes_get(handle, "number"), 1)
        values = eccodes.codes_get_values(handle).reshape(2, 4)
        np.testing.assert_allclose(values[:, 0], [6, 2], atol=0.001)

    def test_water_level_keeps_the_places_in_the_area(self) -> None:
        def source(level: float) -> bytes:
            file = Dataset("points.nc", "w", memory=1024)
            for name, size in (("time", 2), ("station", 2), ("namelen", 20)):
                file.createDimension(name, size)
            clock = file.createVariable("time", "f8", ("time",))
            clock.units = "seconds since 2026-12-27 00:00:00   ! model time"
            clock[:] = [21600, 21960]
            names = file.createVariable("station_name", "S1", ("station", "namelen"))
            names[:] = np.array(
                [list(n.ljust(20)) for n in ("Prickley Bay Grenada", "Boston")],
                dtype="S1",
            )
            file.createVariable("x", "f8", ("station",))[:] = [-61.77, -71.05]
            file.createVariable("y", "f8", ("station",))[:] = [11.98, 42.36]
            file.createVariable("zeta", "f8", ("time", "station"))[:] = level
            return bytes(file.close())

        def get(_: tuple, path: str) -> bytes:
            if path.endswith("swl.nc"):
                raise md.NotPublishedError(path)
            return source(0.5 if path.endswith("cwl.nc") else 0.25)

        with (
            tempfile.TemporaryDirectory() as base,
            mock.patch.object(md, "_get", side_effect=get),
        ):
            (report,) = md.download(
                "noaa_stofs", RUN, base=Path(base), say=lambda _: None
            )
            table = mr.water_level(md.run_folder("noaa_stofs", RUN, Path(base)))
        self.assertEqual((report.status, report.missing), ("incomplete", ["surge"]))
        self.assertEqual(table["water level"].tolist(), [0.5, 0.5])
        self.assertEqual(table["tide"].tolist(), [0.25, 0.25])
        self.assertEqual(table.index[0], pd.Timestamp("2026-12-27 06:00"))


class Disk(unittest.TestCase):
    def test_only_old_runs_with_a_manifest_are_deleted(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            data = Path(folder) / "noaa_gfs" / "data"
            for name in ("2026-12-25_00Z", "2026-12-26_00Z", "2026-12-27_00Z", "mine"):
                (data / name).mkdir(parents=True)
                if name != "2026-12-25_00Z":
                    (data / name / "manifest.json").write_text("{}")
            removed = md.remove_old_runs("noaa_gfs", 1, Path(folder))
            self.assertEqual([path.name for path in removed], ["2026-12-26_00Z"])
            self.assertEqual(
                sorted(path.name for path in data.iterdir()),
                ["2026-12-25_00Z", "2026-12-27_00Z", "mine"],
            )

    def test_stops_at_the_limit(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            reports = md.download(
                "dwd_aicon", RUN, base=Path(folder), max_gb=0, say=lambda _line: None
            )
        self.assertEqual([report.status for report in reports], ["disk limit"])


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

    def test_names_a_field_that_a_source_does_not_have(self) -> None:
        spec = md._parts_spec(
            "y.grib2", ("https://a",), (6, 12), {"T": "T{step}", "R": "R{step}"}
        )

        def get(_hosts: tuple, path: str) -> bytes:
            if path in ("R6", "R12", "T12"):
                raise md.NotPublishedError(path)
            return message("2t", 6)

        with mock.patch.object(md, "_get", side_effect=get), ThreadPoolExecutor(2) as p:
            report = md._download_file("m", RUN, spec, self.folder, md.AREA, p)
        self.assertEqual((report.status, report.fields), ("incomplete", 1))
        self.assertEqual(report.missing, ["R", "T at 12 h"])

    def test_an_incomplete_file_is_fetched_again_while_the_run_is_recent(self) -> None:
        spec = md._parts_spec("y.grib2", ("https://a",), (6,), {"T": "T", "R": "R"})
        published = {"T"}

        def get(_hosts: tuple, path: str) -> bytes:
            if path not in published:
                raise md.NotPublishedError(path)
            return message("2t", 6)

        def status(run: datetime) -> tuple[str, list[str], int]:
            source.reset_mock()
            [report] = md.download(
                "m", run, area=None, base=self.folder, say=lambda _line: None
            )
            return report.status, report.missing, source.call_count

        now = datetime.now(md.UTC).replace(tzinfo=None)
        recent, old = now - timedelta(hours=8), now - timedelta(hours=30)
        with (
            mock.patch.object(md, "files_for", return_value=[spec]),
            mock.patch.object(md, "_get", side_effect=get) as source,
        ):
            for run in (recent, old):
                self.assertEqual(status(run), ("incomplete", ["R"], 2))
            self.assertEqual(status(recent), ("incomplete", ["R"], 2))
            self.assertEqual(status(old), ("incomplete", ["R"], 0))
            published.add("R")
            self.assertEqual(status(recent), ("saved", [], 2))
            self.assertEqual(status(recent), ("already here", [], 0))

    def test_copernicus_is_left_out_without_a_key(self) -> None:
        spec = md.CATALOGUE["cams_dust"][0]
        with mock.patch.object(md, "_cams_key", return_value=None):
            report = md._download_file("m", RUN, spec, self.folder, None, None)
        self.assertEqual(report.status, "needs a key")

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
    def test_the_spread_is_not_mixed_with_the_mean(self) -> None:
        with tempfile.TemporaryDirectory() as base:
            folder = Path(base)
            for name, value in (
                ("gefs_mean_f000-f120_6h.grib2", 300.15),
                ("gefs_spread_f000-f120_6h.grib2", 2),
                ("gefs_mean_pl_f000-f120_12h.grib2", 280),
                ("gefs_members_sfc_f000-f120_6h.grib2", 310),
            ):
                (folder / name).write_bytes(message("2t", value=value))
            table = mr.point_table(folder)
        self.assertAlmostEqual(table.loc[24, "temp C"], 27, places=1)

    def test_reads_the_difference_from_normal_at_grenada(self) -> None:
        with tempfile.TemporaryDirectory() as base:
            folder = Path(base) / "2026-12-08_00Z"
            folder.mkdir()
            with Dataset(folder / "NMME.prate.anom.nc", "w") as file:
                axes = {
                    "target": 803 + np.arange(3),
                    "lat": np.arange(-90, 91),
                    "lon": np.arange(360),
                }
                for name, axis in axes.items():
                    file.createDimension(name, axis.size)
                    file.createVariable(name, "f4", (name,))[:] = axis
                field = file.createVariable("fcst", "f4", tuple(axes))
                field.units = "mm/s"
                field[:] = 0  # the last month stays empty
                field[:2, 102, 298] = np.array([1, 2]) / 86400
            table = mr.nmme_outlook(folder)
        self.assertEqual(table["NMME"].tolist(), [31, 62])
        self.assertEqual([str(m) for m in table.index], ["2026-12", "2027-01"])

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

    def test_rain_total_from_any_way_of_counting(self) -> None:
        def total(*amounts: tuple[int, int, float]) -> dict:
            table = pd.DataFrame(amounts, columns=["start", "hour", "value"])
            return mr.running(table).to_dict()

        self.assertEqual(total((0, 6, 1.0), (0, 12, 3.0)), {0: 0, 6: 1, 12: 3})
        self.assertEqual(total((0, 1, 1.0), (1, 2, 2.0)), {0: 0, 1: 1, 2: 3})
        self.assertEqual(
            total((0, 3, 1.0), (0, 6, 2.0), (6, 9, 4.0)), {0: 0, 3: 1, 6: 2, 9: 6}
        )
        # The hour from 1 to 2 is absent, so there is no total after it.
        self.assertEqual(total((0, 1, 1.0), (2, 3, 2.0)), {0: 0, 1: 1})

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
