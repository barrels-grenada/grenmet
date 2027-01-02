"""Analytics settings (ADR-0075). All optional: unset means switched off."""

from typing import Literal

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class AnalyticsConfig(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env.local",
        env_ignore_empty=True,
        hide_input_in_errors=True,
        extra="ignore",
    )

    # A PostHog personal API key with only the `person:write` scope, and the id
    # of the project it deletes from. Both unset: nothing is sent, and requests
    # wait in `analytics.account_erasure` until both are set.
    POSTHOG_PERSONAL_API_KEY: SecretStr = SecretStr("")
    POSTHOG_PROJECT_ID: str = ""
    POSTHOG_API_HOST: Literal["https://us.posthog.com", "https://eu.posthog.com"] = (
        "https://us.posthog.com"
    )


analytics_settings = AnalyticsConfig()
