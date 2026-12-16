# cap-oet notice

cap-oet
Copyright (c) 2026 WMO RAF
--------------------------------------------------------------------------------
## Disclaimer
This is NOT an official or standardised set of icons for the OASIS Event Terms. No
standards body -- OASIS, OCHA, WMO or any other -- has endorsed these mappings, and the
choice of icon for each event code is a judgement call, not a specification.

It is an internal effort to standardise the icons used across the warning tools
developed at https://github.com/wmo-raf -- including cap-composer, cap-aggregator and
ClimWeb -- so that the same event type looks the same wherever it is displayed or
communicated.

The event terms themselves are standard, and come from the OASIS CAP Event Terms List
v1.2: https://docs.oasis-open.org/emergency/cap-etl/v1.2/cap-etl-v1.2.html

--------------------------------------------------------------------------------
cap-oet packages the OASIS Event Terms List (OET v1.2) together with an SVG icon for
each of its 224 CAP event codes.

The icons are NOT original artwork. Every one is vendored from an existing open icon
set — the OCHA Humanitarian Icons, or Font Awesome Free — recoloured to
fill="currentColor" and, for Font Awesome, normalised into a 48x48 viewBox. Those sets
remain under their own licenses, reproduced below.

Which license applies to what:

  * The Python code, templates, build scripts and documentation  -> MIT (below)
  * The OET v1.2 data (src/cap_oet/data/oet_v1_2.py)             -> OASIS (below)
  * Icons listed in mapping.py::OCHA_SOURCED                     -> OCHA (below)
  * Icons listed in mapping.py::FA_SOURCED  ("fa:<name>")        -> CC BY 4.0 (below)

--------------------------------------------------------------------------------
## cap-oet code: MIT License (https://opensource.org/licenses/MIT)
In cap-oet, the MIT license applies to all non-icon files.

Copyright (c) 2026 WMO RAF

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in the
Software without restriction, including without limitation the rights to use, copy,
modify, merge, publish, distribute, sublicense, and/or sell copies of the Software,
and to permit persons to whom the Software is furnished to do so, subject to the
following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

--------------------------------------------------------------------------------
United Nations Office for the Coordination of Humanitarian Affairs (OCHA)
(https://www.unocha.org)
--------------------------------------------------------------------------------
## OCHA Humanitarian Icons (the SVG files in src/cap/event_icons/)
Icon library: https://brand.unocha.org/d/xEPytAUjC3sH/icons

The OCHA Humanitarian Icons are published by OCHA (https://www.unocha.org) and are
licensed under Creative Commons Attribution 3.0 IGO (CC BY 3.0 IGO,
https://creativecommons.org/licenses/by/3.0/igo/). The 69 files in event_icons/ are
the OCHA-sourced icons of wmo-raf/cap-oet (commit a01f5cf2546f731c8843c92988dd37e24ac34a30,
src/cap_oet/templates/cap_oet/icons/OET-nnn.svg) for the OASIS terms that
event_term_map.py uses, copied unchanged (upstream recoloured them to
fill="currentColor"). Credit, shown in the footer of every page that shows an icon:

    Source: OCHA

Questions and additional formats: ochavisual@un.org

This is NOT an official or standardised set of icons for the OASIS Event Terms; no
standards body, OCHA included, has endorsed the choice of icon for each term.

No Font Awesome icon is copied here. A term whose upstream icon is Font Awesome has no
icon in this repository and the desk and public pages show none for it.

## OASIS Event Terms List (OET v1.2)
The event codes, terms, groupings and CAP categories in
src/cap_oet/data/oet_v1_2.py are adapted from the OASIS Common Alerting Protocol
Event Terms List, Version 1.2:

    https://docs.oasis-open.org/emergency/cap-etl/v1.2/cap-etl-v1.2.html

Copyright (c) OASIS Open. Used under the OASIS IPR Policy
(https://www.oasis-open.org/policies-guidelines/ipr/).
