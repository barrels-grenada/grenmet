"""The DRAFT "Daily airfield inspection" (#1881).

Written in our own words from the subjects of public ICAO guidance: Annex 14
Volume I (maintenance of pavements and visual aids, condition of the movement
area, obstacles), Doc 9981 PANS-Aerodromes (aerodrome inspections) and Doc 9137
Part 8 (airport operational services). It is not ICAO text and not approved: the
authority must check and approve it before publishing it.
"""

from .schemas import TemplateCreate

#: section key, title, then ``(criterion key, what is checked, severity if failed)``.
_SECTIONS = (
    (
        "runway",
        "Runway and runway strip",
        (
            ("rwy_fod", "Runway clear of loose objects and debris", "critical"),
            (
                "rwy_surface",
                "Pavement free of cracks, holes, loose material",
                "critical",
            ),
            ("rwy_water", "No standing water; drains clear", "medium"),
            ("rwy_rubber", "No build-up of rubber or other contaminant", "medium"),
            ("rwy_strip", "Strip and end safety area even and free of hazards", "high"),
        ),
    ),
    (
        "taxiways",
        "Taxiways",
        (
            ("twy_fod", "Taxiways clear of loose objects and debris", "high"),
            ("twy_surface", "Pavement and edges in sound condition", "medium"),
        ),
    ),
    (
        "aprons",
        "Aprons and stands",
        (
            ("apn_fod", "Aprons clear of loose objects and spills", "high"),
            ("apn_surface", "Pavement in sound condition", "medium"),
            ("apn_equipment", "Ground equipment parked in its marked places", "low"),
        ),
    ),
    (
        "visual_aids",
        "Lights, markings and signs",
        (
            ("lights", "Lights present, clean, unbroken and working", "high"),
            ("markings", "Markings clear and easy to see", "medium"),
            ("signs", "Signs and wind direction indicator sound and visible", "medium"),
        ),
    ),
    (
        "perimeter",
        "Fence, gates and drainage",
        (
            ("fence", "Perimeter fence whole, with no gaps or climbing aids", "high"),
            ("gates", "Gates closed, locked or attended", "high"),
            ("drains", "Ditches and covers sound and clear", "medium"),
        ),
    ),
    (
        "surroundings",
        "Obstacles, wildlife and works",
        (
            ("obstacles", "No new obstacle; obstacle lights working", "high"),
            ("wildlife", "No birds or animals that endanger aircraft", "high"),
            ("works", "Works areas marked, lit and kept within limits", "high"),
        ),
    ),
)


def daily_airfield_inspection() -> TemplateCreate:
    return TemplateCreate.model_validate(
        {
            "name": "Daily airfield inspection",
            "description": (
                "DRAFT. The airport authority must check and approve this checklist "
                "before it is published and used."
            ),
            "sections": [
                {
                    "key": key,
                    "title": title,
                    "criteria": [
                        {
                            "key": criterion,
                            "label": label,
                            "kind": "pass_fail",
                            "require_note": "on_fail",
                            "severity": severity,
                            "fault_label": f"Fault: {label}",
                        }
                        for criterion, label, severity in criteria
                    ],
                }
                for key, title, criteria in _SECTIONS
            ],
        }
    )
