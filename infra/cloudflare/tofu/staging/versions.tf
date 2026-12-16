terraform {
  required_version = ">= 1.10.0"

  required_providers {
    cloudflare = {
      source = "cloudflare/cloudflare"
      # Exact pin (ADR-0083). Bump in its own PR; the provider allowlist
      # guardrail (slice 3) compares this line.
      version = "5.11.0"
    }
  }

  # State lives in the owner-created R2 bucket (S3 API). Nothing secret here:
  # bucket, endpoint and keys come from `tofu init -backend-config=...` and the
  # AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY environment variables. Client-side
  # encryption comes from the TF_ENCRYPTION environment variable (see README).
  backend "s3" {
    key                         = "staging/terraform.tfstate"
    region                      = "auto"
    skip_credentials_validation = true
    skip_region_validation      = true
    skip_requesting_account_id  = true
    skip_metadata_api_check     = true
    skip_s3_checksum            = true
    use_path_style              = true
    # S3 conditional writes: lock file next to the state (R2 supports If-None-Match).
    use_lockfile = true
  }
}

# Refuse to run unencrypted: TF_ENCRYPTION must supply the key provider and
# method (README), and plain state or plans are rejected.
terraform {
  encryption {
    state {
      enforced = true
    }
    plan {
      enforced = true
    }
  }
}

# The token comes from CLOUDFLARE_API_TOKEN in the environment, never a variable.
provider "cloudflare" {}
