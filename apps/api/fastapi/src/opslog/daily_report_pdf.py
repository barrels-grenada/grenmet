"""The daily report as a PDF, made the way the shift handover is (``handover_pdf``).

CPU-bound and synchronous: call it through ``run_in_threadpool``.
"""

from html import escape

from .handover_pdf import STYLE, cut_text, para, when, write_pdf
from .report_schemas import (
    OpsLogReportContent,
    OpsLogReportLine,
    OpsLogReportPart,
    OpsLogReportPublic,
    ReportPartState,
)

OWN_TITLES = (
    ("staffing", "Staffing"),
    ("equipment", "Equipment out of service"),
    ("works", "Works in progress"),
    ("remark", "Remark for management"),
)
NOT_REPORTED = "Not reported"


def _line(line: OpsLogReportLine) -> str:
    facts = [
        *(["LATE"] if line.late else []),
        *([when(line.at)] if line.at else []),
        *line.details,
        *([line.person_name] if line.person_name else []),
    ]
    meta = para(" | ".join(facts), "meta") if facts else ""
    return f'<div class="item">{meta}{para(cut_text(line.text))}</div>'


def _part(part: OpsLogReportPart) -> str:
    return _reported(part) + "".join(para(gap, "warn") for gap in part.gaps)


def _reported(part: OpsLogReportPart) -> str:
    title = escape(part.title)
    if part.state is ReportPartState.HIDDEN:
        return f"<h2>{title}</h2>{para(part.note or '')}"
    if part.state is ReportPartState.NOT_REPORTED:
        return f"<h2>{title}</h2>{para(f'{NOT_REPORTED}. {part.note or ""}')}"
    body = ""
    group: str | None = None
    for line in part.lines:
        if line.group != group:
            group = line.group
            body += f"<h3>{escape(group or '')}</h3>"
        body += _line(line)
    left_out = part.total - len(part.lines)
    more = para(f"{left_out} more are not listed here.", "warn") if left_out > 0 else ""
    return f"<h2>{title} ({part.total})</h2>{body}{more}"


def _own(content: OpsLogReportContent) -> str:
    return "".join(
        f"<h2>{title}</h2>{para(getattr(content.own, name) or NOT_REPORTED)}"
        for name, title in OWN_TITLES
    )


def render_report_html(report: OpsLogReportPublic, organisation: str) -> str:
    version, content = report.version, report.content
    if version is None or content is None:
        raise ValueError("A report that was not sent has no PDF")
    place = f"{organisation}, {report.airport}" if report.airport else organisation
    facts = [
        f"{place}. {report.day:%A %d %B %Y}.",
        f"Version {version.number}, sent {when(version.submitted_at)} by "
        f"{version.submitted_by_name or 'Unknown'}.",
        *([f"Why it changed: {version.reason}"] if version.reason else []),
        "Times are Grenada time (UTC-4). Private log entries are never included.",
    ]
    warnings = []
    if not content.whole_day:
        warnings.append(
            "Sent before the day was over. It covers the day until "
            f"{when(content.covers_until)}."
        )
    if report.latest is not None and report.latest.number != version.number:
        warnings.append(f"Replaced by version {report.latest.number}.")
    return (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        f"<title>Daily report {report.day:%Y-%m-%d}</title>"
        f"<style>{STYLE} h3 {{ font-size: 10.5pt; margin: 3mm 0 1mm; }}</style>"
        "</head><body><h1>Daily operations report</h1>"
        + "".join(para(fact, "meta") for fact in facts)
        + "".join(para(warning, "warn") for warning in warnings)
        + _own(content)
        + "".join(_part(part) for part in content.parts)
        + "</body></html>"
    )


def render_report_pdf(report: OpsLogReportPublic, organisation: str) -> bytes:
    return write_pdf(render_report_html(report, organisation))
