from src.exceptions import AppException


class TropicalSystemConflict(AppException):
    def __init__(self, message: str) -> None:
        super().__init__(message, 409)
