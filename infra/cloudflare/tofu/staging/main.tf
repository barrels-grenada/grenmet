# Staging root (ADR-0083, #2697). Hosts below are the Workers already built for
# staging (docs/operations/*-on-workers.md). Every target defaults to none, so
# merging this root changes nothing until a cutover PR flips a target.
#
# Not here on purpose: weather.staging.barrels.gd (gms stays on Docker, decision
# of 11 Dec 2026, docs/operations/gms-on-workers.md).

module "gmsdash" {
  source = "../modules/web-host"

  account_id         = var.account_id
  zone_id            = var.zone_id
  hostname           = "gmsdash.staging.barrels.gd"
  target             = var.gmsdash_target
  worker_service     = "gmsdash-web-staging"
  worker_environment = null

  # No Access application: the Worker's own staging password gate (#3638) is the
  # gate, and the runbook says to delete any Access app that exists.
  access = { enabled = false, allowed_emails = [] }
}

module "gaa_admin" {
  source = "../modules/web-host"

  account_id         = var.account_id
  zone_id            = var.zone_id
  hostname           = "gms.staging.barrels.gd"
  target             = var.gaa_admin_target
  require_access     = true
  worker_service     = "gaa-admin-web-staging"
  worker_environment = null

  # The Worker has no password gate, so Access replaces Traefik's basic auth.
  # Always enabled: an empty email list fails validation in the module instead
  # of planning to destroy the Access application.
  access = {
    enabled        = true
    allowed_emails = var.gaa_admin_access_emails
  }
}
