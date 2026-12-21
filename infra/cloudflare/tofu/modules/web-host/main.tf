# One Barrels web host on Cloudflare (ADR-0083). First slice: target = worker.
# droplet and pages targets are added by the slices that need them; the
# validation below rejects them until then so a typo cannot plan a cutover.

terraform {
  required_providers {
    cloudflare = {
      source = "cloudflare/cloudflare"
    }
  }
}

variable "account_id" {
  type        = string
  description = "Cloudflare account id."
}

variable "zone_id" {
  type        = string
  description = "Zone id of barrels.gd."
}

variable "hostname" {
  type        = string
  description = "Full host name, for example gmspro.staging.barrels.gd."
}

variable "target" {
  type        = string
  description = "Where the host is served from. Changing it is the cutover."
  validation {
    condition     = contains(["none", "worker"], var.target)
    error_message = "target must be none (no Worker domain managed) or worker in this slice."
  }
}

variable "worker_service" {
  type        = string
  default     = null
  description = "Worker name (wrangler.jsonc name or env name). Required when target = worker."
}

variable "worker_environment" {
  type        = string
  default     = null
  description = "Worker environment for the custom domain; null for a service without environments."
}

variable "access" {
  type = object({
    enabled          = bool
    allowed_emails   = list(string)
    session_duration = optional(string, "24h")
  })
  default     = { enabled = false, allowed_emails = [] }
  description = "Cloudflare Access application in front of the host. Staff hosts only; a host covered by the staging-wide Access application needs none."
  validation {
    condition     = !var.access.enabled || length(var.access.allowed_emails) > 0
    error_message = "An enabled Access application needs at least one allowed email."
  }
}

variable "require_access" {
  type        = bool
  default     = false
  description = "When true, target = worker needs an enabled Access application (hosts without their own gate)."
}

locals {
  worker_domain = var.target == "worker"
}

resource "cloudflare_workers_custom_domain" "this" {
  count = local.worker_domain ? 1 : 0

  account_id  = var.account_id
  zone_id     = var.zone_id
  hostname    = var.hostname
  service     = var.worker_service
  environment = var.worker_environment

  lifecycle {
    precondition {
      condition     = var.worker_service != null
      error_message = "worker_service is required when target = worker."
    }
    precondition {
      condition     = !var.require_access || var.access.enabled
      error_message = "This host must not be served by a Worker without an Access application."
    }
  }
}

resource "cloudflare_zero_trust_access_policy" "this" {
  count = var.access.enabled ? 1 : 0

  account_id = var.account_id
  name       = "${var.hostname} allowed staff"
  decision   = "allow"
  include = [
    for email in var.access.allowed_emails : { email = { email = email } }
  ]
}

resource "cloudflare_zero_trust_access_application" "this" {
  count = var.access.enabled ? 1 : 0

  account_id       = var.account_id
  name             = var.hostname
  domain           = var.hostname
  type             = "self_hosted"
  session_duration = var.access.session_duration
  policies = [
    { id = cloudflare_zero_trust_access_policy.this[0].id, precedence = 1 }
  ]
}
