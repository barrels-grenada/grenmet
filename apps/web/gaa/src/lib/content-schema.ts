import { z } from "zod";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/u;

const isoDate = z
  .string()
  .regex(ISO_DATE, "Write the date as YYYY-MM-DD.")
  .refine((value) => {
    const day = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value);
  }, "This day is not in the calendar.");

const person = z.object({ name: z.string(), role: z.string() });

export const pageFrontMatter = z
  .object({
    content: z.string(),
    title: z.string(),
    /** One or two sentences under the title; also the search description. */
    lead: z.string(),
    /** The day the Authority confirmed the names below. */
    asOf: isoDate.optional(),
    /** Bodies of the leadership page. A group without people shows its text only. */
    groups: z
      .array(
        z.object({
          name: z.string(),
          intro: z.string(),
          people: z.array(person).default([]),
        })
      )
      .default([]),
    /** Positions for the careers page; each goes away after its last day. */
    positions: z
      .array(
        z.object({
          title: z.string(),
          areas: z.array(z.string()).min(1),
          airport: z.string(),
          /** Required: a reader must know the last day to apply. */
          closes: isoDate,
        })
      )
      .default([]),
  })
  .refine(
    (page) => page.asOf || page.groups.every((group) => !group.people.length),
    { message: "Names need the day they were confirmed.", path: ["asOf"] }
  );

export const airportFrontMatter = z.object({
  content: z.string(),
  name: z.string(),
  /** Shown under the name, so that readers recognise a renamed airport. */
  formerName: z.string().optional(),
  /** Three letters on tickets and bag tags. Leave out when there is none. */
  iata: z.string().length(3).optional(),
  icao: z.string().length(4),
  place: z.string(),
  operational: z.boolean(),
  image: z.string().startsWith("/images/"),
  imageAlt: z.string().min(10),
  /** The part of the photo that stays in view when it is cropped (CSS object-position). */
  focus: z.string().default("50% 50%"),
  /** The years of service, and one or two sentences, for the first page. */
  years: z.string(),
  short: z.string(),
  /** Page on the airport website, for passengers. */
  sitePath: z.string().startsWith("/"),
  order: z.number().int(),
});

export const PROJECT_STATUSES = ["completed", "planned", "long-term"] as const;

export const projectFrontMatter = z
  .object({
    content: z.string(),
    title: z.string(),
    summary: z.string(),
    status: z.enum(PROJECT_STATUSES),
    /** The year it was completed, or the year the plan is from. */
    year: z.number().int().min(2000).optional(),
    /**
     * The project on its colour panel: a very large word or number, a plain
     * title, a sentence or two and, for finished work, what was delivered.
     */
    panel: z.object({
      sign: z.string().max(5),
      unit: z.string().optional(),
      title: z.string(),
      text: z.string(),
      points: z.array(z.string()).default([]),
      link: z.string(),
    }),
    order: z.number().int(),
  })
  .refine((project) => project.status === "long-term" || project.year, {
    message: "A completed or planned project needs its year.",
    path: ["year"],
  });

export const newsFrontMatter = z.object({
  content: z.string(),
  title: z.string(),
  summary: z.string(),
  /** Leave out when the real date is not known: the page says so. */
  publishedAt: isoDate.optional(),
});

export const noticeFrontMatter = z
  .object({
    content: z.string(),
    title: z.string(),
    summary: z.string(),
    kind: z.enum(["tender", "notice"]),
    reference: z.string().optional(),
    opens: isoDate,
    /** Required for a tender: a bidder must know the last day. */
    closes: isoDate.optional(),
    /** Local time in Grenada, 24-hour. Without it the whole day counts. */
    closesTime: z.string().regex(CLOCK_TIME).optional(),
    /** A file under public/documents. */
    document: z.string().startsWith("/documents/").optional(),
  })
  .refine((notice) => notice.kind !== "tender" || notice.closes, {
    message: "A tender needs a closing date.",
    path: ["closes"],
  })
  .refine((notice) => !notice.closes || notice.closes >= notice.opens, {
    message: "The closing date is before the opening date.",
    path: ["closes"],
  })
  .refine((notice) => !notice.closesTime || notice.closes, {
    message: "A closing time needs a closing date.",
    path: ["closesTime"],
  });
