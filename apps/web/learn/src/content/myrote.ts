import type { Route } from "next";

/**
 * MYROTE's Everyday Grenadian Creole course. The words come from the captions
 * of the MYROTE 473 videos, shared with the channel's consent. The captions
 * are automatic, so the pages always say that spelling and meaning may vary.
 */
export const MYROTE_CHANNEL_URL = "https://www.youtube.com/@myrote_473";

export interface CreoleLesson {
  readonly description: string;
  readonly minutes: number;
  readonly number: number;
  readonly phrase: {
    readonly creole: string;
    readonly english: string;
    readonly note: string;
  };
  readonly slug: string;
  readonly takeaways: readonly string[];
  readonly theme: string;
  readonly title: string;
  readonly videoId: string;
}

export const creoleLessons: readonly CreoleLesson[] = [
  {
    slug: "start-with-a-hello",
    number: 1,
    title: "Start with a hello",
    theme: "Greetings",
    minutes: 3,
    description:
      "The small exchange that opens a door: greet somebody, ask how they are, and answer back.",
    videoId: "DN41EKDZK4U",
    takeaways: [
      "Nouvelle: greetings",
      "Bonjour: good morning",
      "Kouman ou ye? How are you?",
    ],
    phrase: {
      creole: "Kouman ou ye?",
      english: "How are you?",
      note: "Say it to somebody you already know. Language grows through use.",
    },
  },
  {
    slug: "name-the-people",
    number: 2,
    title: "Name the people",
    theme: "Pronouns",
    minutes: 5,
    description:
      "The pronouns that let a sentence move from me to you, from us to them, and back again.",
    videoId: "LsYJA5C517s",
    takeaways: [
      "Mwen: I, me, my",
      "Ou: you, your (one person)",
      "Nou: we, our",
      "Ye: they, them, their",
    ],
    phrase: {
      creole: "Ye ka jwe.",
      english: "They are playing.",
      note: "A sentence from the classroom lesson. Listen for the rhythm, not only the translation.",
    },
  },
  {
    slug: "count-what-you-can-see",
    number: 3,
    title: "Count what you can see",
    theme: "Numbers",
    minutes: 4,
    description:
      "Numbers are a gentle way to start speaking: at home, in a classroom, at the market.",
    videoId: "IRke73Djpvg",
    takeaways: [
      "An nou konte jiska dis: let's count to ten",
      "Yon, de, twa: one, two, three",
      "Kat, senk, sis: four, five, six",
    ],
    phrase: {
      creole: "An nou konte jiska dis.",
      english: "Let's count to ten.",
      note: "Use it as an invitation: count together, then keep going.",
    },
  },
  {
    slug: "learn-through-living",
    number: 4,
    title: "Learn through living",
    theme: "Food, music and memory",
    minutes: 6,
    description:
      "Follow Creole through food, music, dance, stories, weather, work and the ordinary jokes of a day.",
    videoId: "Y6llRrXrcNA",
    takeaways: [
      "Saraka: food, music and dance in community",
      "Listen for expressions in context",
      "Ask what a phrase carries, not only what it translates to",
    ],
    phrase: {
      creole: "Mèsi a pil.",
      english: "Thank you very much.",
      note: "The videos also have a fuller form: Mèsi a chay.",
    },
  },
  {
    slug: "keep-the-tongue-moving",
    number: 5,
    title: "Keep the tongue moving",
    theme: "Passing it on",
    minutes: 5,
    description:
      "Children, classrooms, workshops, and one more person willing to say one thing in Creole.",
    videoId: "MqzgvvrtMOc",
    takeaways: [
      "Teach one phrase to somebody younger",
      "Make room for local variation",
      "Build from one useful sentence",
    ],
    phrase: {
      creole: "An nou.",
      english: "Let's go, or let us.",
      note: "A small invitation with a big direction: keep moving together.",
    },
  },
];

export const phraseCategories = [
  { id: "hello", label: "Greetings" },
  { id: "people", label: "People" },
  { id: "numbers", label: "Numbers" },
  { id: "community", label: "Community" },
] as const;

export type PhraseCategory = (typeof phraseCategories)[number]["id"];

export interface Phrase {
  readonly category: PhraseCategory;
  readonly creole: string;
  readonly english: string;
}

export const phrasebook: readonly Phrase[] = [
  { creole: "Nouvelle.", english: "Greetings.", category: "hello" },
  { creole: "Bonjour.", english: "Good morning.", category: "hello" },
  { creole: "Kouman ou ye?", english: "How are you?", category: "hello" },
  {
    creole: "Mwen la.",
    english: "I am here, or I am there.",
    category: "hello",
  },
  { creole: "Moun", english: "People.", category: "people" },
  { creole: "Mwen", english: "I, me, my.", category: "people" },
  { creole: "Ou", english: "You, your (one person).", category: "people" },
  {
    creole: "Li / i",
    english: "He, she, it; his, him, her.",
    category: "people",
  },
  { creole: "Nou", english: "We, our.", category: "people" },
  { creole: "Zot", english: "You, your (more than one).", category: "people" },
  { creole: "Ye", english: "They, them, their.", category: "people" },
  { creole: "Yon", english: "One.", category: "numbers" },
  { creole: "De", english: "Two.", category: "numbers" },
  { creole: "Twa", english: "Three.", category: "numbers" },
  { creole: "Kat", english: "Four.", category: "numbers" },
  { creole: "Senk", english: "Five.", category: "numbers" },
  { creole: "Sis", english: "Six.", category: "numbers" },
  {
    creole: "An nou konte jiska dis.",
    english: "Let's count to ten.",
    category: "numbers",
  },
  {
    creole: "Mèsi a pil.",
    english: "Thank you very much.",
    category: "community",
  },
  { creole: "An nou.", english: "Let's go, or let us.", category: "community" },
  { creole: "Ye ka jwe.", english: "They are playing.", category: "community" },
];

const ACCENTS = /\p{Diacritic}/gu;

/** Lower case without accents, so "mesi" finds "Mèsi". */
function plain(value: string): string {
  return value.normalize("NFD").replace(ACCENTS, "").toLowerCase();
}

export function searchPhrases(
  query: string,
  category: PhraseCategory | "all"
): readonly Phrase[] {
  const wanted = plain(query.trim());
  return phrasebook.filter(
    (phrase) =>
      (category === "all" || phrase.category === category) &&
      plain(`${phrase.creole} ${phrase.english}`).includes(wanted)
  );
}

export function creoleLessonPath(lesson: CreoleLesson): Route {
  return `/myrote/${lesson.slug}` as Route;
}

export function videoUrl(lesson: CreoleLesson): string {
  return `https://www.youtube.com/watch?v=${lesson.videoId}`;
}
