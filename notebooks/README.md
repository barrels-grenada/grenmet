# Notebooks

Weather model download, analysis and MetPy exploration notebooks for Grenada
(TGPY, Maurice Bishop International Airport). Requires Python 3.14 and uv.

## Set up

The notebooks get their own environment in `notebooks/.venv`. Run this from
the repository root; a plain `uv sync --package notebooks` would replace the
API's packages in the shared root `.venv`.

```bash
UV_PROJECT_ENVIRONMENT=notebooks/.venv uv sync --frozen --package notebooks
```

## Run the notebooks

Start JupyterLab from the repository root, in WSL:

```bash
UV_PROJECT_ENVIRONMENT=notebooks/.venv uv run --frozen --package notebooks jupyter lab --notebook-dir notebooks
```

Cells run with the notebook's own folder as the working directory, so `data/`
lands next to each notebook. Edit the surrounding Python in Zed as usual.

## Run order

1. `models/download_all.ipynb`: every model for the last four complete runs (00,
   06, 12 and 18 UTC), about 20 GB to download and 2.5 GB on disk. For one model,
   use `models/<model>/download.ipynb`. Both write to
   `models/<model>/data/YYYY-MM-DD_HHZ/` (git-ignored) and keep files that are
   already complete.
2. `models/<model>/analysis.ipynb`: reads the newest run (set `RUN_DIR` for
   another), prints the TGPY nearest-point tables and writes `canonical_sfc.csv`.
   The exception is `ecmwf_ens`, which gives probabilities only.
3. `models/ensemble/compare.ipynb`: reads `canonical_sfc.csv` from IFS, AIFS,
   GFS, GEFS and AIFS-ENS for the newest run that all of them have, draws the
   side-by-side heatmap (`models/ensemble/heatmap.png`, git-ignored) and joins the
   rain probabilities of ENS and GEFS.

The same downloads from a terminal, in `notebooks/models`:

```bash
python model_downloads.py --models all --runs 4          # last four runs
python model_downloads.py --models noaa_gfs --runs "2026-12-27 06"
python model_downloads.py --models all --runs 4 --plan   # sizes only
```

`--full` (or `FULL = True` in a notebook) adds the long range and the ensemble
members: about 20 GB for one run of all six models.

## Models and runs

Checked against the files of 27 December 2026. All six models run at 00, 06, 12
and 18 UTC.

| Folder | Model | 00 and 12 UTC | 06 and 18 UTC | Core download per run |
| --- | --- | --- | --- | --- |
| `ecmwf_ifs` | ECMWF IFS HRES (deterministic) | to 360 h | to 144 h | 1.1 GB |
| `ecmwf_ens` | ECMWF ENS (50 members) | to 360 h | to 144 h, members only | 0.2 to 0.4 GB |
| `ecmwf_aifs` | ECMWF AIFS-single (AI deterministic) | to 360 h | to 360 h | 0.5 GB |
| `ecmwf_aifs_ens` | ECMWF AIFS-ENS (AI ensemble) | to 360 h | to 360 h | 0.7 GB |
| `noaa_gfs` | NOAA GFS | to 384 h | to 384 h | 1.8 GB |
| `noaa_gefs` | NOAA GEFS (31 members) | to 240 h | to 240 h | 0.6 GB |

The core files go to 120 h. Each field is cut to 0–30°N, 85–15°W before it is saved.

- `models/model_downloads.py` holds the list of files and fields for every model.
  `download_all.ipynb` shows it as a table.
- `models/model_readers.py` gives every model the same names and units.
- ECMWF makes no ENS probability, mean or spread files for 06 and 18 UTC. The
  notebooks count the probabilities from the 50 members instead.
- Data comes from the Google and Amazon copies first. ECMWF's own server is the
  last choice, because it allows 500 connections in total.
- ECMWF open data is CC BY 4.0: name ECMWF as the source wherever the data is shown.
  NOAA data is public domain.

Tests, without network: `notebooks/.venv/bin/python -m unittest discover -s notebooks/tests`

Column names and units shared by every analysis notebook:
[`models/CANONICAL_PARAMS.md`](models/CANONICAL_PARAMS.md).

## Satellite

`satellite/goes19_gfs_grenada.ipynb` overlays the latest GOES-19 infrared and
water-vapour imagery on GFS pressure, 850 hPa wind and rain for Grenada. Run
it from `satellite/` (Jupyter does this for you); downloads cache in
`satellite/data/` (git-ignored). See [`satellite/README.md`](satellite/README.md).
Use the `notebooks/.venv` environment above, not a plain `uv run` from the
repository root.

## MetPy

`metpy/unidata.ipynb` indexes about 1,000 Unidata and MetPy example notebooks
(search by topic, such as `skew` or `radar`). The examples live in
`metpy/sources/`, which is git-ignored; `metpy/manifest.json` records where
each one came from. `metpy/cartopy.ipynb` is a map-drawing starter.

Commit notebooks without outputs (clear all outputs before saving).
