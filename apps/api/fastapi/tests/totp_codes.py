"""Authenticator codes for tests."""

from datetime import UTC, datetime

import pyotp


def wrong_authenticator_code(secret: str) -> str:
    """A six-digit code the server will not accept for ``secret``.

    Secrets in tests are random, so a fixed code such as "000000" is now and then the
    right one. The server accepts the previous, current and next time step; the step
    after those is avoided too, in case the clock moves on before the code is checked.
    """
    totp = pyotp.TOTP(secret)
    current = totp.timecode(datetime.now(UTC))
    live = {totp.generate_otp(current + offset) for offset in (-1, 0, 1, 2)}
    # One more candidate than there are live codes, so one is always free.
    candidates = ("000000", "111111", "222222", "333333", "444444")
    return next(code for code in candidates if code not in live)
