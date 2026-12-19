"""Hazard library: platform module, split out of ``cap`` (#3002, ADR-0077).

Owner: GMS operational service (warnings); Barrels maintains the code. GMS
policy lives here now: the colour-to-severity map (``levels._AWARENESS``) and
the approved-library matrix lookup (``matrix.py``). Before editing, read the
"GMS policy" rule and the read-before-you-change table in ``src/cap/AGENTS.md``.
"""
