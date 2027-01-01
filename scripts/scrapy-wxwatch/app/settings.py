# Scrapy settings for app project
#
# For simplicity, this file contains only settings considered important or
# commonly used. You can find more settings consulting the documentation:
#
#     https://docs.scrapy.org/en/latest/topics/settings.html
#     https://docs.scrapy.org/en/latest/topics/downloader-middleware.html
#     https://docs.scrapy.org/en/latest/topics/spider-middleware.html

import os
from pathlib import Path

from dotenv import load_dotenv

from app.config import ImageStorageConfig

_PROJECT_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(dotenv_path=_PROJECT_ROOT / ".env.local")

BOT_NAME = "app"

SPIDER_MODULES = ["app.spiders"]
NEWSPIDER_MODULE = "app.spiders"

ADDONS: dict[str, object] = {}


# Crawl responsibly by identifying yourself
USER_AGENT = "wxwatch/1.0 (Weather Image Archiver)"

# Obey robots.txt rules
ROBOTSTXT_OBEY = True

# Concurrency and throttling settings
CONCURRENT_REQUESTS_PER_DOMAIN = 1
DOWNLOAD_DELAY = 1

# Disable cookies (enabled by default)
# COOKIES_ENABLED = False

# An unattended run needs no console and opens no port. Scrapy has two consoles.
TELNETCONSOLE_ENABLED = False
REMOTE_CONTROL_ENABLED = False

# Override the default request headers:
# DEFAULT_REQUEST_HEADERS = {
#    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
#    "Accept-Language": "en",
# }

# Enable or disable spider middlewares
# See https://docs.scrapy.org/en/latest/topics/spider-middleware.html
# SPIDER_MIDDLEWARES = {
#    "app.middlewares.AppSpiderMiddleware": 543,
# }

# Enable or disable downloader middlewares
# See https://docs.scrapy.org/en/latest/topics/downloader-middleware.html
# DOWNLOADER_MIDDLEWARES = {
#    "app.middlewares.AppDownloaderMiddleware": 543,
# }

# Enable or disable extensions
# See https://docs.scrapy.org/en/latest/topics/extensions.html
# EXTENSIONS = {
#    "scrapy.extensions.telnet.TelnetConsole": None,
# }

# Configure item pipelines
# See https://docs.scrapy.org/en/latest/topics/media-pipeline.html
# Pipeline order matters: identify the source, then download/inspect, then record.
ITEM_PIPELINES = {
    "app.pipelines.SpiderNamePipeline": 100,  # Add spider name to items
    "app.pipelines.MinutePathImagesPipeline": 200,  # Download images
    "app.pipelines.FastApiPipeline": 300,  # Persist through FastAPI
}

# Local development stores images under this project; a complete STORAGE_*
# configuration switches Scrapy to its native S3-compatible storage adapter.
# Lowercase: Scrapy takes every uppercase name of this file as a setting.
_storage = ImageStorageConfig.from_env(
    os.environ, default_local_store=_PROJECT_ROOT / "data" / "images"
)
IMAGES_STORE = _storage.images_store
AWS_ENDPOINT_URL = _storage.endpoint_url
AWS_REGION_NAME = _storage.region
# Keep the keys out of the settings: ArchiveS3Store takes them from the environment.
MEDIA_STORAGES = {"s3": "app.storage.ArchiveS3Store"}
FILES_STORE_S3_ACL = _storage.object_acl

# Pictures reach the public site under their source's name: know who sent them.
DOWNLOAD_VERIFY_CERTIFICATES = True

# Allow redirects for image downloads (fixes http->https redirects)
MEDIA_ALLOW_REDIRECTS = True

# Retry configuration
RETRY_ENABLED = True
RETRY_TIMES = 3
RETRY_HTTP_CODES = [500, 502, 503, 504, 408, 429]

# Enable and configure the AutoThrottle extension
# See https://docs.scrapy.org/en/latest/topics/autothrottle.html
AUTOTHROTTLE_ENABLED = True
AUTOTHROTTLE_START_DELAY = 1
AUTOTHROTTLE_MAX_DELAY = 10
AUTOTHROTTLE_TARGET_CONCURRENCY = 1.0

# Keep production one-shot runs fresh. Developers may opt in with
# `-s HTTPCACHE_ENABLED=1` when invoking Scrapy directly.
# See https://docs.scrapy.org/en/latest/topics/downloader-middleware.html#httpcache-middleware-settings
HTTPCACHE_ENABLED = False
HTTPCACHE_EXPIRATION_SECS = 3600  # 1 hour
HTTPCACHE_DIR = ".scrapy/httpcache"
HTTPCACHE_IGNORE_HTTP_CODES = [500, 502, 503, 504]
HTTPCACHE_STORAGE = "scrapy.extensions.httpcache.FilesystemCacheStorage"

# Logging
LOG_LEVEL = "INFO"
LOG_FORMAT = "%(asctime)s [%(name)s] %(levelname)s: %(message)s"

# Set settings whose default value is deprecated to a future-proof value
FEED_EXPORT_ENCODING = "utf-8"
