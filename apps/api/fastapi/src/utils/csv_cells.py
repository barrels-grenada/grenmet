"""Spreadsheet-safe CSV cells."""


def safe_cell(value: str) -> str:
    """Stop a spreadsheet reading text such as ``=1+1`` as a formula."""
    return f"'{value}" if value[:1] in {"=", "+", "-", "@", "\t", "\r"} else value
