"""Weather image and edition exceptions for messages raised from more than one route."""

from src.exceptions import NotFoundError

# In the kernel with the archive session that raises it (#2873).
from src.weather_archive import ImageMetadataUnavailableError

__all__ = [
    "EditionNotFoundError",
    "ImageMetadataUnavailableError",
    "ImageNotFoundError",
]


class ImageNotFoundError(NotFoundError):
    def __init__(self) -> None:
        super().__init__("Image not found")


class EditionNotFoundError(NotFoundError):
    def __init__(self) -> None:
        super().__init__("Edition not found")
