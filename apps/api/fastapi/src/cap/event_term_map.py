"""Grenada hazard events to OASIS Event Terms (OETv1.2) (#1308).

Pure data and lookups, no DB. Keys are the event names of ``catalogue.HAZARD_GROUPS``
(compared case-insensitively); values are OASIS terms spelled as in ``event_terms``.
The mapping is a first draft that GMS reviews on staging before the flag
``cap-oasis-event-terms`` is switched on. The event text a forecaster types is never
changed: the term is added as an ``eventCode`` next to it. An event that is not listed
(free text) gets ``other event``, so every warning still carries a valid term.
"""

from src.cap.event_terms import OET_CODE_BY_TERM, OET_VALUE_NAME
from src.cap.schemas import CapAlertPublic, CapNameValue

FALLBACK_TERM = "other event"

_GROUP_TERMS: dict[str, dict[str, str]] = {
    "tropical": {
        "Tropical Depression": "tropical depression",
        "Tropical Cyclone Watch": "cyclone",
        "Tropical Cyclone Warning": "cyclone",
        "Tropical Storm Watch": "tropical storm",
        "Tropical Storm Warning": "tropical storm",
        "Hurricane Watch": "hurricane",
        "Hurricane Warning": "hurricane",
    },
    "rain": {
        "Heavy Rainfall Advisory": "rain",
        "Heavy Rainfall Watch": "rain",
        "Heavy Rainfall Warning": "rain",
        "Flash Flood": "flash flood",
        "Flash Flood Watch": "flash flood",
        "Flash Flood Warning": "flash flood",
        "River Flood": "flood",
        "Urban Flood": "flood",
        "Surface Water Flood": "overland flood",
        "Reservoir Release": "dam issue",
    },
    "thunder": {
        "Thunderstorm": "thunderstorm",
        "Lightning": "lightning",
        "Severe Thunderstorm Watch": "thunderstorm",
        "Severe Thunderstorm Warning": "thunderstorm",
        "High Wind Advisory": "wind",
        "High Wind Warning": "wind",
        "Squall": "squall",
        "Downburst": "wind shear",
        "Tornado": "tornado",
        "Waterspout": "waterspout",
        "Hail": "hail",
    },
    "marine": {
        "Small Craft Advisory": "hazardous seas",
        "Rough Seas": "hazardous seas",
        "Hazardous Swell": "swells",
        "High Surf Advisory": "high surf",
        "Gale Warning": "wind",
        "Storm Warning": "storm",
        "High Swell Advisory": "swells",
        "Rip Current Statement": "rip current issue",
        "Dangerous Coastal Currents": "rip current issue",
        "Storm Surge": "storm surge",
        "Coastal Inundation Advisory": "coastal flood",
        "Coastal Flood": "coastal flood",
        "Wave Overtopping": "high seas",
        "Acute Coastal Erosion": "shoreline threat",
    },
    "heat": {
        "Heat Advisory": "heat",
        "Excessive Heat Warning": "heat",
        "Heatwave": "heat",
        "Drought": "drought",
        "Prolonged Dry Spell": "drought",
        "Fire Weather": "wildfire",
    },
    "air": {
        "Saharan Dust Advisory": "blowing dust",
        "Saharan Dust Warning": "blowing dust",
        "Smoke": "dense smoke",
        "Dense Fog": "dense fog",
        "Haze": "limited visibility",
        "Hazardous Air Pollution": "air quality",
        "Extreme Ultraviolet Exposure": "ultraviolet",
    },
    "earth": {
        "Earthquake": "earthquake",
        "Damaging Aftershock": "earthquake",
        "Liquefaction": "geophysical issue",
        "Ground Settlement": "geophysical issue",
        "Subsidence": "sinkhole",
        "Ground Collapse": "sinkhole",
    },
    "landslide": {
        "Landslide": "landslide",
        "Mudflow": "mudslide",
        "Debris Flow": "debris flow",
        "Rockfall": "falling object",
        "Unstable Slope": "landslide",
    },
    "volcano": {
        "Volcanic Unrest": "volcanic activity",
        "Volcanic Eruption": "volcanic eruption",
        "Volcanic Ashfall": "ashfall",
        "Airborne Volcanic Ash": "ashfall",
        "Volcanic Gas": "volcanic activity",
        "Submarine Volcanic Hazard": "volcanic activity",
        "Kick-em-Jenny Volcanic Activity": "volcanic activity",
    },
    "tsunami": {
        "Tsunami Information Statement": "tsunami",
        "Tsunami Watch": "tsunami",
        "Tsunami Advisory": "tsunami",
        "Tsunami Warning": "tsunami",
        "Tsunami Currents": "tsunami",
    },
    "fire": {
        "Bushfire": "bush fire",
        "Forest Fire": "forest fire",
        "Residential Fire": "structure fire",
        "Commercial Fire": "structure fire",
        "Industrial Fire": "industrial fire",
        "Landfill Fire": "fire",
        "Vessel Fire": "fire",
        "Fuel Storage Fire": "chemical fire",
        "Gas Cylinder Explosion": "explosion threat",
        "Major Explosion": "explosion threat",
    },
    "hazmat": {
        "Chemical Spill": "toxic spill",
        "Toxic Gas Release": "toxic plume",
        "LPG Leak": "chemical hazard",
        "Fuel Leak": "fuel issue",
        "Pesticide Incident": "chemical hazard",
        "Hazardous Waste Release": "contamination",
        "Dangerous Goods Accident": "chemical hazard",
    },
    "marine-pollution": {
        "Oil Spill": "oil spill",
        "Marine Chemical Discharge": "toxic spill",
        "Marine Sewage Contamination": "contamination",
        "Hazardous Floating Debris": "shoreline threat",
        "Contaminated Bathing Water": "contaminated water",
    },
    "water-food": {
        "Drinking Water Contamination": "contaminated water",
        "Water Treatment Failure": "potable water",
        "Sewage Intrusion": "contaminated water",
        "Foodborne Outbreak": "food contamination",
        "Contaminated Food": "food contamination",
        "Urgent Product Recall": "product safety",
    },
    "health": {
        "Infectious Disease Outbreak": "disease outbreak",
        "Epidemic": "disease outbreak",
        "Pandemic": "disease outbreak",
        "Vector-borne Disease Threat": "contagious disease",
        "Zoonotic Outbreak": "disease outbreak",
        "Mass Poisoning": "public health",
        "Hazardous Exposure": "public health",
    },
    "environment": {
        "Harmful Algal Bloom": "blue-green algae",
        "Hazardous Sargassum Accumulation": "environmental issue",
        "Fish Kill": "environmental issue",
        "Environmental Contamination": "contamination",
        "Dangerous Animal Incident": "dangerous animal",
        "Invasive Species Incident": "environmental issue",
    },
    "agriculture": {
        "Crop Pest Outbreak": "plant health issue",
        "Plant Disease": "plant health issue",
        "Livestock Disease": "animal disease",
        "Animal Feed Contamination": "animal feed",
        "Threat to Food Production": "food supply",
    },
    "water-infrastructure": {
        "Major Water Supply Failure": "potable water",
        "Dangerous Water Shortage": "potable water",
        "Reservoir Failure": "dam break",
        "Embankment Failure": "dyke break",
        "Dangerous Water Main Failure": "water main break",
        "Wastewater System Failure": "sewer",
    },
    "energy": {
        "Dangerous Power Outage": "power outage",
        "Fallen Live Wires": "power utility",
        "Electrical Infrastructure Fire": "power utility",
        "Dangerous Fuel Supply Disruption": "fuel issue",
    },
    "communications": {
        "Emergency Number Failure": "emergency telephone outage",
        "Major Telecommunications Outage": "communications service disruption",
        "Public Warning Channel Failure": "network message notification",
        "Essential Service Cyber Incident": "cybercrime threat",
    },
    "buildings": {
        "Building Collapse": "building collapse",
        "Bridge Failure": "bridge collapse",
        "Retaining Wall Collapse": "building structure hazard",
        "Unsafe Structure": "building structure hazard",
        "Scaffolding Failure": "building structure hazard",
        "Crane Failure": "building structure hazard",
        "Falling Structural Debris": "falling object",
    },
    "road": {
        "Major Road Crash": "road vehicle accident",
        "Hazardous Materials Road Crash": "road vehicle accident",
        "Road Collapse": "road issue",
        "Dangerous Road Obstruction": "road closure",
        "Community Access Blocked": "road closure",
    },
    "aviation": {
        "Aircraft Accident": "aircraft crash",
        "Airport Emergency": "airport closure",
        "Aviation Public Safety Hazard": "aviation hazard",
    },
    "maritime": {
        "Vessel Collision": "transportation",
        "Vessel Grounding": "transportation",
        "Vessel Sinking": "transportation",
        "Person Overboard": "over water search",
        "Ferry Emergency": "transportation",
        "Port Hazard": "transportation",
        "Dangerous Navigation Obstruction": "transportation",
    },
    "security": {
        "Credible Bomb Threat": "bomb threat",
        "Suspicious Explosive Device": "explosion threat",
        "Armed Threat": "dangerous person threat",
        "Terrorism": "terrorist incident",
        "Violent Disturbance": "civil protest",
        "Imminent Public Safety Threat": "safety",
    },
    "crowd": {
        "Crowd Crush": "public facility",
        "Dangerous Overcrowding": "public facility",
        "Venue Emergency": "public facility",
        "Mass Casualty Incident": "public health",
    },
    "rescue": {
        "Missing Child": "child abduction",
        "Vulnerable Missing Person": "missing person(s)",
        "Overdue Vessel": "over water search",
        "Lost Person": "missing person(s)",
        "Public Search Assistance": "search event",
    },
    "radiological": {
        "Lost Radioactive Source": "radioactive material release",
        "Damaged Radioactive Source": "radioactive material release",
        "Radiation Release": "radiation",
        "Radioactive Contamination": "radioactive material release",
        "Nuclear Incident": "nuclear power plant",
        "Deliberate Biological Threat": "biological",
    },
    "other": {"Other Emergency": "other event"},
}

#: Event name (lower case) to OASIS term.
OET_TERM_BY_EVENT: dict[str, str] = {
    event.lower(): term
    for group in _GROUP_TERMS.values()
    for event, term in group.items()
}


def event_term_for(event: str) -> str:
    """The OASIS term for a Grenada event name; ``other event`` when not listed."""
    return OET_TERM_BY_EVENT.get(event.strip().lower(), FALLBACK_TERM)


def event_code_for(event: str) -> str:
    """The OET code (``OET-nnn``) for a Grenada event name."""
    return OET_CODE_BY_TERM[event_term_for(event)]


def with_event_terms(alert: CapAlertPublic) -> CapAlertPublic:
    """A copy of ``alert`` whose info blocks each carry an OET ``eventCode``.

    An info block that already has an ``OET:v1.2`` code keeps it. Event text and every
    other field are untouched. Used only when the ``cap-oasis-event-terms`` flag is on.
    """
    infos = []
    for info in alert.info:
        if any(code.value_name == OET_VALUE_NAME for code in info.event_codes):
            infos.append(info)
            continue
        code = CapNameValue(value_name=OET_VALUE_NAME, value=event_code_for(info.event))
        infos.append(info.model_copy(update={"event_codes": [*info.event_codes, code]}))
    return alert.model_copy(update={"info": infos})


__all__ = [
    "FALLBACK_TERM",
    "OET_TERM_BY_EVENT",
    "OET_VALUE_NAME",
    "event_code_for",
    "event_term_for",
    "with_event_terms",
]
