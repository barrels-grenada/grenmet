# Staging root (ADR-0083, #2697). Hosts below are the Workers already built for
# staging (docs/operations/*-on-workers.md). Every target defaults to none, so
# merging this root changes nothing until a cutover PR flips a target.
#
# Not here on purpose: weather.staging.barrels.gd (gms stays on Docker, decision
# of 11 Dec 2026, docs/operations/gms-on-workers.md).

# GMS Pro host since #4264. The old gmsdash host below stays (additive) while it
# redirects. The 301 itself is Traefik's (docker-compose.deploy.yml, router
# web-gmsdash-old); the zone's redirect phase belongs to
# scripts/production/cloudflare-redirect-rules.py, so no ruleset is declared
# here: a second ruleset in that phase would clash with it. When the Worker
# serves the old host, set gmsdash_target and extend that script instead.
module "gmspro" {
  source = "../modules/web-host"

  account_id         = var.account_id
  zone_id            = var.zone_id
  hostname           = "gmspro.staging.barrels.gd"
  target             = var.gmspro_target
  worker_service     = "gmsdash-web-staging"
  worker_environment = null

  access = { enabled = false, allowed_emails = [] }
}

module "gmsdash" {
  source = "../modules/web-host"

  account_id         = var.account_id
  zone_id            = var.zone_id
  hostname           = "gmsdash.staging.barrels.gd"
  target             = var.gmsdash_target
  worker_service     = "gmsdash-web-staging"
  worker_environment = null

  # No per-host Access application: the one Access application over
  # *.staging.barrels.gd (managed outside this module) is the gate, and the
  # Worker only adds noindex (apps/web/gmsdash/staging-worker.mjs).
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

  # Access fronts the Worker (a Worker has no Traefik).
  # Always enabled: an empty email list fails validation in the module instead
  # of planning to destroy the Access application.
  access = {
    enabled        = true
    allowed_emails = var.gaa_admin_access_emails
  }
}

module "hr" {
  source = "../modules/web-host"

  account_id         = var.account_id
  zone_id            = var.zone_id
  hostname           = "hr.staging.barrels.gd"
  target             = var.hr_target
  require_access     = true
  worker_service     = "hr-web-staging"
  worker_environment = null

  # No password gate in the Worker, so Access fronts it. HR holds staff records.
  access = {
    enabled        = true
    allowed_emails = var.hr_access_emails
  }
}

module "ops" {
  source = "../modules/web-host"

  account_id         = var.account_id
  zone_id            = var.zone_id
  hostname           = "ops.staging.barrels.gd"
  target             = var.ops_target
  require_access     = true
  worker_service     = "ops-web-staging"
  worker_environment = null

  access = {
    enabled        = true
    allowed_emails = var.ops_access_emails
  }
}
