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

1. `models/download_all.ipynb`: the six main models for the last four complete runs (00,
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

The dust, hurricane, AI and other global models have one notebook,
`models/new_models.ipynb`: it downloads the ones you choose and shows their values at
the airport.

Waves, storm surge and the outlook for weeks and months are in
`models/ocean_seasonal.ipynb`, about 0.3 GB for one run of all five models.

The same downloads from a terminal, in `notebooks/models`:

```bash
python model_downloads.py --models main --runs 4         # last four runs
python model_downloads.py --models dust noaa_aigfs       # a group and a model
python model_downloads.py --models ocean seasonal        # waves, surge, months ahead
python model_downloads.py --models main --runs 4 --keep 8 --max-gb 50
python model_downloads.py --models noaa_gfs --runs "2026-12-27 06"
python model_downloads.py --models main --runs 4 --plan  # sizes only
```

`--full` (or `FULL = True` in a notebook) adds the long range and the ensemble
members: about 20 GB for one run of the six main models.

- `--keep 8` deletes all but the 8 newest runs of each model that it downloaded.
  Without it nothing is deleted.
- `--max-gb 50` starts no new file once all runs together take 50 GB.
- `--area` takes `standard`, `atlantic` (as far as the Sahara), `eastern-caribbean` or
  `globe`. The dust models use `atlantic` unless you say otherwise, the rest `standard`.

## Main models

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

## Dust, hurricane, AI and other global models

Checked on 28 December 2026. "Tried" says whether real files were downloaded and read.

| Folder | Model | Runs (UTC) | Core per run | Tried | Licence |
| --- | --- | --- | --- | --- | --- |
| `noaa_gefs_aerosol` | NOAA GEFS-Aerosols: dust and all particles | all four | 0.15 GB | yes | public domain |
| `dwd_icon_art` | German dust forecast, 26 km | all four | 0.05 GB | archived run | CC BY 4.0 |
| `cams_dust` | Copernicus dust and particles, 40 km | 00, 12 | not known | no, needs a key | CC BY |
| `dwd_icon` | German ICON, 13 km | all four | 1.1 GB | from a mirror | CC BY 4.0 |
| `dwd_aicon` | German AI model | all four | 0.4 GB | archived run | CC BY 4.0 |
| `noaa_aigfs` | NOAA AI model | all four | 0.7 GB | yes | public domain |
| `ukmo_global` | UK Met Office, 10 km; 06 and 18 UTC to 66 h | all four | 1.4 GB | yes | CC BY-SA 4.0 |
| `ukmo_ens` | UK Met Office ensemble, 18 members, about 11 h late | all four | 1.1 GB | yes | CC BY-SA 4.0 |
| `canada_gdps` | Canadian global model, 15 km | 00, 12 | not known | no | open, name the source |
| `canada_geps` | Canadian ensemble | 00, 12 | not known | no | open, name the source |
| `noaa_hafs` | NOAA hurricane model, per Atlantic storm | when there is a storm | 0.3 GB | yes | public domain |
| `nhc_tracks` | Official and model storm tracks | when there is a storm | small | no | public domain |

- "Mirror" and "archived run": the German server was out of reach, so the files came from
  a copy at source.coop. The downloader itself uses only the German server.
- ICON, ICON-ART and AICON come on triangles. They are saved on a regular grid, each point
  with the value of the nearest triangle.
- The Met Office files are NetCDF. They are saved as GRIB2 like the rest. CC BY-SA means
  that a product made from them must carry the same licence.
- Canadian field names that turn out wrong show up under `missing`.
- `cams_dust` needs a free account at <https://ads.atmosphere.copernicus.eu>. Accept the
  licence on the data set's page, then put your key in the environment as `ADS_API_KEY`,
  or in `~/.cdsapirc`. Never put it in a notebook.

## Waves, storm surge, weeks and months ahead

Checked on 28 December 2026. All are public domain.

| Folder | Model | Runs (UTC) | Core per run | Tried |
| --- | --- | --- | --- | --- |
| `noaa_gfs_wave` | GFS waves, 18 km: wind sea and three swells, to 120 h | all four | 0.03 GB | yes |
| `noaa_gefs_wave` | Chance of high or long waves from 31 members, to 240 h | all four | 0.12 GB | yes |
| `noaa_stofs` | STOFS-2D-Global: tide and surge at coast points, to 180 h | all four | 0.08 GB | yes |
| `noaa_cfs` | CFSv2: 45 days every 6 hours, nine monthly means; about 12 h late | all four | 0.09 GB | yes |
| `noaa_nmme` | Six seasonal models, difference from normal | once a month | about 0.05 GB | no |

- The model tables use two points at sea, `SEA_POINTS` in `model_readers.py`: east and
  west of Grenada. GEFS waves are higher than GFS waves behind the islands, because its
  grid is coarser.
- STOFS has one point in Grenada, Prickly Bay (spelled "Prickley" in the file). Its maps
  stop at Puerto Rico. Levels are above the geoid, not above the zero of a sea chart, and
  leave out breaking waves.
- CFSv2 gives raw values with the errors of the model. NMME gives the difference from
  normal, so use that one to call a month wet or dry.
- NMME runs are named after the 8th of the month: `--runs "2026-12-08 00"`. The file names
  come from the server's list for May 2026. The server was out of reach for a download.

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
