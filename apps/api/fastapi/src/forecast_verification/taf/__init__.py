"""TAF verification (#4102): issued TAFs scored against the METARs that followed.

The method is the one Caribbean met services were given in 2007: NWS *Aviation
Verify*, adopted by CIMH as the CMO TAF verification program. It judges a TAF the
way a pilot must use it. Every TAF is cut into five minute slots; each slot is
compared with the report in force, by operational ceiling and visibility category,
flight category, wind, gusts and weather. Method, definitions and where this
differs from the spreadsheet: ``docs/operations/taf-verification.md``.

Pure functions, no I/O and no web framework, so a script or a notebook can use it:

- ``conditions``: what a METAR or a TAF group says, in the categories scored.
- ``timeline``: the report in force in each slot, and where conditions varied.
- ``groups``: which forecast counts while a TEMPO or PROB group is in force.
- ``score``: the comparison and the tallies.
"""
