"""Sites belong to a client organisation; contractors serve sites (#2926 slice 2).

Additive. ``sites.client_organisation_id`` names the main-database organisation
that is the client of the site; it is empty until a scope manager sets it (the
janitorial database cannot read the main one, so no migration guesses it).
``contractor_sites`` records which contractor serves which site and for what
dates; one row per contractor and site, the dates are edited in place.
"""

from alembic import op

revision = "janitorial_0007"
down_revision = "janitorial_0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE sites ADD COLUMN client_organisation_id TEXT"
    )  # migration-safety: nullable column, no default, no rewrite
    op.execute(  # migration-safety: table is created in this revision, no rows yet
        """
        CREATE TABLE contractor_sites (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          contractor_id UUID NOT NULL REFERENCES contractors(id),
          site_id INTEGER NOT NULL REFERENCES sites(id),
          starts_on DATE NOT NULL,
          ends_on DATE,
          revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
          created_by UUID NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          CONSTRAINT contractor_sites_dates CHECK (
            ends_on IS NULL OR ends_on >= starts_on),
          CONSTRAINT contractor_sites_pair_key UNIQUE (contractor_id, site_id)
        );
        CREATE INDEX contractor_sites_site_idx ON contractor_sites (site_id);
        """
    )


def downgrade() -> None:
    # Retained data: the site clients and contractor links decide who reads what.
    raise NotImplementedError("Site clients and contractor links are retained data")
