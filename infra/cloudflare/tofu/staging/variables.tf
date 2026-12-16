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
  default     = []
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
