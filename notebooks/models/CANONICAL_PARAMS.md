# Canonical Parameter Set — Grenada NWP Notebooks

All analysis notebooks normalize raw GRIB fields to these canonical column names.
NaN is used where a model does not provide that field.
This table is the contract for the heatmap in `ensemble/compare.ipynb`.

## Surface parameters (3-hourly or 6-hourly)

| Canonical column | Units | IFS | AIFS | GFS | GEFS mean | AIFS-ENS mean | GRIB source |
|---|---|---|---|---|---|---|---|
| `t2m_c` | °C | ✓ `2t` | ✓ `2t` | ✓ `TMP 2m` | ✓ `TMP 2m` | ✓ `2t` | subtract 273.15 |
| `d2m_c` | °C | ✓ `2d` | ✓ `2d` | ✓ `DPT 2m` | ✓ `DPT 2m` | ✗ | subtract 273.15 |
| `msl_hpa` | hPa | ✓ `msl` | ✓ `msl` | ✓ `PRMSL` | ✓ `PRMSL` | ✓ `msl` | divide by 100 |
| `sp_hpa` | hPa | ✓ `sp` | ✓ `sp` | ✓ `PRES sfc` | ✓ `PRES sfc` | ✗ | divide by 100 |
| `wspd_kt` | kt | ✓ `10u+10v` | ✓ `10u+10v` | ✓ `UGRD+VGRD` | ✓ `UGRD+VGRD` | ✓ `10si` | m/s × 1.944 |
| `wdir` | ° | ✓ | ✓ | ✓ | ✓ | ✗ (no components) | arctan2(v,u) |
| `fg10_kt` | kt | ✓ `10fg` | ✗ | ✓ `GUST` | ✓ `GUST` | ✗ | m/s × 1.944 |
| `tcc_pct` | % | ✓ `tcc` | ✓ `tcc` | ✓ `TCDC` | ✓ `TCDC` | ✗ | |
| `tp_mm` | mm in 6 h | ✓ `tp` | ✓ `tp` | ✓ `APCP` | ✓ `APCP`* | ✗ | diff × 1000 |
| `tcwv` | kg/m² | ✓ `tcwv` | ✓ `tcw` | ✓ `PWAT` | ✓ `PWAT` | ✗ | rename |
| `cape` | J/kg | ✓ `mucape` | ✗ | ✓ `CAPE` | ✓ `CAPE` | ✗ | |

*GEFS rain starts again every 6 hours. `model_readers.py` turns it into a running total.

### New tropical parameters (added 2026-06-02)

| Canonical column | Units | IFS | AIFS | GFS | GEFS mean | AIFS-ENS mean | Notes |
|---|---|---|---|---|---|---|---|
| `skt_c` | °C | ✓ `skt` | ✓ `skt` | ✓ `TMP:sfc` | ✗ | ✓ cf `skt` | subtract 273.15 |
| `cp_mm` | mm in 6 h | ✓ `cp` | ✓ `cp` | ✓ `ACPCP` | ✗ | ✓ cf `cp` | diff ×1000 |
| `lcc_pct` | % | ✓ `lcc` | ✓ `lcc` | ✓ `LCDC` | ✗ | ✓ cf `lcc` | |
| `mcc_pct` | % | ✓ `mcc` | ✓ `mcc` | ✓ `MCDC` | ✗ | ✓ cf `mcc` | |
| `hcc_pct` | % | ✓ `hcc` | ✓ `hcc` | ✓ `HCDC` | ✗ | ✓ cf `hcc` | |
| `cin` | J/kg | ✗ | ✗ | ✓ `CIN` | ✓ `CIN` | ✗ | |
| `olr_wm2` | W/m² | ✓ `ttr` | ✗ | ✓ `ULWRF` | ✓ `ULWRF` | ✗ | ECMWF: −diff/period_s; GFS: direct |
| `blh_m` | m | ✗ | ✗ | ✓ `HPBL` | ✗ | ✗ | |
| `lhf` | W/m² | ✗ | ✗ | ✓ `LHTFL` | ✓ `LHTFL` | ✗ | mean since the last 6-hour mark |
| `shf` | W/m² | ✗ | ✗ | ✓ `SHTFL` | ✓ `SHTFL` | ✗ | mean since the last 6-hour mark |

## Upper-air parameters (12-hourly, 10 levels: 1000–200 hPa)

| Canonical column | Units | IFS | AIFS | GFS | Notes |
|---|---|---|---|---|---|
| `t_c` | °C | ✓ `t` | ✓ `t` | ✓ `TMP` | subtract 273.15 |
| `gh` | m | ✓ `gh` | ✓ `gh` | ✓ `HGT` | |
| `ua_wspd_kt` | kt | ✓ `u+v` | ✓ `u+v` | ✓ `UGRD+VGRD` | m/s × 1.944 |
| `ua_wdir` | ° | ✓ | ✓ | ✓ | |
| `w` | Pa/s | ✓ `w` | ✓ `w` | ✓ `VVEL` | |
| `q_gkg` | g/kg | ✓ `q` | ✓ `q` | ✓ `SPFH` | ×1000 |
| `r_pct` | % | ✓ `r` | ✗ | ✓ `RH` | |
| `vort` | ×10⁻⁵ s⁻¹ | ✓ `vo` (rel) | ✗ | ✓ `ABSV` (abs) | ×10⁵; GFS=absolute |
| `div` | ×10⁻⁵ s⁻¹ | ✓ `d` | ✗ | ✗ | |

## Wave parameters (IFS, AIFS and GFS)

| Canonical column | Units | IFS | GFS | Notes |
|---|---|---|---|---|
| `swh` | m | ✓ `swh` | ✓ `HTSGW` | |
| `swh_ft` | ft | ✓ | ✓ | ×3.281 |
| `mwd` | ° | ✓ `mwd` | ✓ `DIRPW` | |
| `pp1d` | s | ✓ `pp1d` | ✓ `PERPW` | peak period |
| `mwp` | s | ✓ `mwp` | ✗ | mean period |

## Names and units

`model_readers.py` does this for every analysis notebook: it renames the NOAA and
AIFS fields, gives rain and runoff in metres since the start of the run, and cloud
as a fraction. The sources differ: rain is in metres in IFS and in millimetres in
AIFS, GFS and GEFS; cloud is a fraction in IFS and a percentage in the others.
