variable "account_id" {
  type        = string
  description = "Cloudflare account id (not secret)."
}

variable "zone_id" {
  type        = string
  description = "Zone id of barrels.gd (not secret)."
}

variable "gaa_admin_access_emails" {
  type        = list(string)
  description = "Emails allowed through the Access application for gms.staging.barrels.gd. Set in an untracked tfvars file or TF_VAR_; staff addresses stay out of the public repo."
  # No default: a plan without the emails errors instead of dropping the app.
  validation {
    condition     = length(var.gaa_admin_access_emails) > 0
    error_message = "gaa_admin_access_emails must list at least one email (Access must never be removed by omission)."
  }
}

variable "hr_access_emails" {
  type        = list(string)
  description = "Emails allowed through the Access application for hr.staging.barrels.gd. Set in an untracked tfvars file or TF_VAR_; staff addresses stay out of the public repo."
  validation {
    condition     = length(var.hr_access_emails) > 0
    error_message = "hr_access_emails must list at least one email (Access must never be removed by omission)."
  }
}

variable "ops_access_emails" {
  type        = list(string)
  description = "Emails allowed through the Access application for ops.staging.barrels.gd. Set in an untracked tfvars file or TF_VAR_; staff addresses stay out of the public repo."
  validation {
    condition     = length(var.ops_access_emails) > 0
    error_message = "ops_access_emails must list at least one email (Access must never be removed by omission)."
  }
}

variable "hr_target" {
  type        = string
  default     = "none"
  description = "none until the HR staging cutover PR sets worker (#2273)."
}

variable "ops_target" {
  type        = string
  default     = "none"
  description = "none until the Ops staging cutover PR sets worker (#1887)."
}

variable "gmspro_target" {
  type        = string
  default     = "none"
  description = "none until the GMS Pro (gmspro.staging) cutover PR sets worker (#4264)."
}

variable "gmsdash_target" {
  type        = string
  default     = "none"
  description = "none until the gmsdash staging cutover PR sets worker."
}

variable "gaa_admin_target" {
  type        = string
  default     = "none"
  description = "none until the gaa-admin staging cutover PR sets worker."
}
