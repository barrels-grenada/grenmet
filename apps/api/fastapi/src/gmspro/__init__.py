"""GMS Pro access: a platform module (ADR-0077). Owner: GMS operational service.

The one gate every GMS Pro read shares, ``access.GmsProReader``, so products such as
``aviationmet`` (TAFs), ``eregister`` (latest METAR) and ``cap`` (warnings) each serve
their own narrow read without importing one another. The screen composes them; no
module reads another's tables. No tables, no routes, no product imports.

Who passes: a member of an organisation holding the ``gmsdash`` entitlement, named in
``X-Barrels-Organisation``, or GMS staff holding ``gmsdash.guidance.view`` with no
header. It is not an ``org``-zone key. Used by ``src/aviationmet/gmspro_router.py``,
``src/eregister/gmspro_router.py`` and ``src/cap/gmspro_router.py``.
"""
