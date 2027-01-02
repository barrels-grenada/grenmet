"""How the ARQ workers connect to Redis.

arq passes no retry to the client by default, so one command that fails ends the
worker process. Two things try again with growing pauses:

- the client, for a command that fails and for opening the TCP connection
  (``worker_redis_settings``);
- ``keep_connecting``, for setting the connection up, which the client leaves
  out of its own retry.

When Redis stays away the error is raised, the process exits and the container
restarts it. A running worker gives up after about 35 seconds when connections
are refused and 70 to 80 seconds when they time out. A drop in the middle of a
command can take a few minutes. At start-up arq's own five further tries apply on
top, so that can take several minutes.

A command whose answer was lost runs again. A job picked up at that moment can
count one try too many and be skipped; the next scheduled run does the work. A
connection lost between the steps of a watched transaction still raises: the
client cannot repeat those.
"""

import asyncio
import logging
from dataclasses import replace
from time import monotonic
from typing import Any

from arq.connections import ArqRedis, RedisSettings
from redis.asyncio.retry import Retry
from redis.backoff import ExponentialBackoff
from redis.exceptions import ConnectionError, TimeoutError

from src.redis_config import redis_config

logger = logging.getLogger(__name__)

RETRIES = 6
MAX_PAUSE_SECONDS = 10
PAUSE_BASE_SECONDS = 0.5
CONNECT_TIMEOUT_SECONDS = 5
# How long setting up a connection is tried again before the error is raised.
OUTAGE_SECONDS = 35


def worker_redis_settings() -> RedisSettings:
    return replace(
        RedisSettings.from_dsn(redis_config.redis_dsn),
        conn_timeout=CONNECT_TIMEOUT_SECONDS,
        retry=Retry(
            ExponentialBackoff(cap=MAX_PAUSE_SECONDS, base=PAUSE_BASE_SECONDS),
            RETRIES,
        ),
        # Without this list the client raises at once, whatever ``retry`` says.
        retry_on_error=[ConnectionError, TimeoutError],
    )


def keep_connecting(redis: ArqRedis) -> None:
    """Try again when a new connection fails while it is being set up."""
    pool = redis.connection_pool
    get_connection = pool.get_connection
    backoff = ExponentialBackoff(cap=MAX_PAUSE_SECONDS, base=PAUSE_BASE_SECONDS)

    async def get_connection_again(*args: Any, **kwargs: Any) -> Any:
        give_up_at = monotonic() + OUTAGE_SECONDS
        failures = 0
        while True:
            try:
                return await get_connection(*args, **kwargs)
            except (ConnectionError, TimeoutError) as error:
                # By time, not by count: each try has retries of its own.
                if monotonic() >= give_up_at:
                    raise
                failures += 1
                if failures == 1:
                    # The class only: the message carries the server's address.
                    logger.warning(
                        "Redis is not answering (%s); trying again",
                        type(error).__name__,
                    )
                await asyncio.sleep(backoff.compute(failures))

    pool.get_connection = get_connection_again
