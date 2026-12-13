"""The versions a sign-up agrees to: what the "Agree and create account" button sends."""

from src.auth import terms

AGREED = {
    "terms_version": terms.CURRENT_TERMS_VERSION,
    "privacy_version": terms.CURRENT_PRIVACY_VERSION,
}
