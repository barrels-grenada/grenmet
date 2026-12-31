"""Object storage whose keys never pass through Scrapy's settings."""

import os
from typing import Any

from scrapy.pipelines.files import S3FilesStore

from app.config import ImageStorageConfig


class ArchiveS3Store(S3FilesStore):
    """Take the keys from the environment, so that no setting holds a key."""

    def __init__(self, uri: str, **config: Any):
        storage = ImageStorageConfig.from_env(os.environ)
        config["AWS_ACCESS_KEY_ID"] = storage.access_key_id
        config["AWS_SECRET_ACCESS_KEY"] = storage.secret_access_key
        super().__init__(uri, **config)
