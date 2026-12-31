import type { TemplateCreate } from "@barrelsgd/api-client";

/**
 * Draft checklists to start from, in our own words, from the subjects of ICAO
 * Annex 14 Volume I (condition of the movement area, maintenance, visual aids,
 * obstacles). Not ICAO text, NOT compared with Doc 9137 (airport services) and not
 * approved: the airport must do both before it publishes them. FastAPI has the one for the whole
 * airfield (`inspections/starter.py`).
 */

/** The same sentence as FastAPI's own starter. */
export const DRAFT_NOTE =
  "DRAFT. The airport authority must check and approve this checklist before it is published and used.";

const HOW_OFTEN =
  "ICAO Annex 14 asks for the movement area to be inspected at least twice a day where the runway code number is 3 or 4, and once a day where it is 1 or 2.";

type Level = "critical" | "high" | "low" | "medium";
type Point = [key: string, label: string, severity: Level, fault: string];
type Part = [key: string, title: string, points: Point[]];

const RUNWAY: Part[] = [
  [
    "surface",
    "Runway surface",
    [
      [
        "rwy_fod",
        "Free of loose objects and debris",
        "critical",
        "Loose objects on the runway",
      ],
      [
        "rwy_pavement",
        "No cracks, holes, broken edges or loose material",
        "critical",
        "Runway pavement damaged",
      ],
      [
        "rwy_water",
        "No standing water",
        "high",
        "Standing water on the runway",
      ],
      [
        "rwy_rubber",
        "No build-up of rubber, and no oil, sand or other contaminant",
        "medium",
        "Contaminant on the runway",
      ],
    ],
  ],
  [
    "strip",
    "Strip and end safety areas",
    [
      [
        "strip_ground",
        "Ground even, with no ruts, holes or washed-out places",
        "high",
        "Strip or end safety area uneven",
      ],
      [
        "strip_objects",
        "No objects, vehicles or equipment that should not be there",
        "high",
        "Object in the strip or end safety area",
      ],
      [
        "strip_grass",
        "Grass at its set height, and not hiding lights or signs",
        "medium",
        "Grass too high at the runway",
      ],
      [
        "strip_drains",
        "Drains and covers sound and clear",
        "medium",
        "Drain at the runway blocked or damaged",
      ],
    ],
  ],
  [
    "visual_aids",
    "Lights, markings and signs",
    [
      [
        "rwy_lights",
        "Runway, threshold and end lights working, clean and unbroken",
        "high",
        "Runway light out or damaged",
      ],
      [
        "papi",
        "Approach slope lights (PAPI) working, clean and not moved",
        "high",
        "PAPI out, dirty or moved",
      ],
      [
        "rwy_markings",
        "Markings clear and easy to see",
        "medium",
        "Runway marking worn",
      ],
      [
        "rwy_signs",
        "Signs working, sound and easy to read",
        "medium",
        "Runway sign out or damaged",
      ],
      [
        "wind_sock",
        "Wind sock whole, free to turn and lit at night",
        "medium",
        "Wind sock damaged",
      ],
    ],
  ],
  [
    "surroundings",
    "Wildlife, obstacles and works",
    [
      [
        "wildlife",
        "No birds or animals that endanger aircraft",
        "high",
        "Birds or animals near the runway",
      ],
      [
        "obstacles",
        "No new obstacle, and obstacle lights working",
        "high",
        "New obstacle or obstacle light out",
      ],
      [
        "works",
        "Works closed off, marked and lit, with nothing left behind",
        "high",
        "Works at the runway not made safe",
      ],
    ],
  ],
];

const APRON: Part[] = [
  [
    "surface",
    "Apron surface",
    [
      [
        "apn_fod",
        "Free of loose objects, litter and debris",
        "high",
        "Loose objects on the apron",
      ],
      [
        "apn_spills",
        "No fuel, oil or other spill",
        "high",
        "Spill on the apron",
      ],
      [
        "apn_pavement",
        "No cracks, holes or loose material; joints sealed",
        "medium",
        "Apron pavement damaged",
      ],
      [
        "apn_drains",
        "Drains and covers sound and clear, no standing water",
        "medium",
        "Drain on the apron blocked or damaged",
      ],
    ],
  ],
  [
    "stands",
    "Stands and markings",
    [
      [
        "apn_markings",
        "Stand, lead-in and safety lines clear and easy to see",
        "medium",
        "Apron marking worn",
      ],
      [
        "apn_lights",
        "Floodlights and apron lights working",
        "medium",
        "Apron light out",
      ],
      [
        "apn_signs",
        "Stand numbers and signs sound and easy to read",
        "low",
        "Apron sign damaged",
      ],
    ],
  ],
  [
    "equipment",
    "Equipment and vehicles",
    [
      [
        "apn_equipment",
        "Equipment parked in its marked places, brakes on",
        "medium",
        "Equipment left outside its place",
      ],
      [
        "apn_chocks",
        "Chocks and cones put away or in use",
        "low",
        "Chocks or cones left on the apron",
      ],
      [
        "apn_extinguishers",
        "Fire extinguishers in place, sealed and in date",
        "high",
        "Fire extinguisher missing or out of date",
      ],
      [
        "apn_fuel_stop",
        "Emergency fuel stop marked and free to reach, where there is one",
        "high",
        "Emergency fuel stop blocked or not marked",
      ],
    ],
  ],
  [
    "people",
    "People, wildlife and works",
    [
      [
        "apn_access",
        "Gates and doors to the apron closed, locked or attended",
        "high",
        "Way to the apron open and unattended",
      ],
      [
        "apn_walkways",
        "Walkways for passengers marked and free",
        "medium",
        "Passenger walkway blocked or not marked",
      ],
      [
        "apn_wildlife",
        "No birds, animals or open food waste",
        "medium",
        "Animals or food waste on the apron",
      ],
      [
        "apn_works",
        "Works closed off, marked and lit",
        "high",
        "Works on the apron not made safe",
      ],
    ],
  ],
];

const made = (name: string, parts: Part[]): TemplateCreate => ({
  description: `${DRAFT_NOTE} ${HOW_OFTEN}`,
  name,
  sections: parts.map(([key, title, points]) => ({
    criteria: points.map(([point, label, severity, fault_label]) => ({
      fault_label,
      key: point,
      kind: "pass_fail",
      label,
      require_note: "on_fail",
      severity,
    })),
    key,
    title,
  })),
});

export const STARTERS = {
  apron: { name: "Apron round" },
  airfield: { name: "Daily airfield inspection" },
  runway: { name: "Runway round" },
} as const;
export type Starter = keyof typeof STARTERS;

/** The checklists that are made here; FastAPI makes the one of the airfield. */
export const STARTER_BODY: Record<
  Exclude<Starter, "airfield">,
  TemplateCreate
> = {
  apron: made(STARTERS.apron.name, APRON),
  runway: made(STARTERS.runway.name, RUNWAY),
};
