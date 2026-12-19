"""GMS Pro access: a platform module (ADR-0077).

The one gate every GMS Pro read shares (``access.GmsProReader``), so products such as
``aviationmet``, ``eregister`` and ``cap`` expose their own narrow read without
importing each other. No tables, no routes.
"""
