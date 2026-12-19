export const BINGO_STORAGE_KEY = "barrels-bingo-projector-v2";
export const BINGO_CHANNEL = "barrels-bingo-projector";

export const SCREEN_ORDER = [
  "welcome",
  "event-details",
  "cards",
  "domino",
  "refreshments",
  "next-game",
  "active-game",
  "winner",
  "between-games",
  "announcement",
  "paused",
  "claim-review",
] as const;

export type ScreenState = (typeof SCREEN_ORDER)[number];
export type PatternType = "four-corners" | "single-line" | "full-house";

export const SCREEN_GROUPS = [
  {
    label: "Event flow",
    screens: ["welcome", "event-details", "cards", "domino", "refreshments"],
  },
  {
    label: "Bingo flow",
    screens: ["next-game", "active-game", "winner", "between-games"],
  },
  {
    label: "Live interventions",
    screens: ["announcement", "paused", "claim-review"],
  },
] as const satisfies ReadonlyArray<{
  label: string;
  screens: readonly ScreenState[];
}>;

export interface BingoSnapshot {
  announcementCountdown: string;
  announcementHeadline: string;
  announcementMessage: string;
  calledNumbers: string[];
  callsMade: number;
  cardColor: string;
  cardIdentifier: string;
  cardMarker: string;
  cardsDescription: string;
  cardsTitle: string;
  claimHeadline: string;
  claimMessage: string;
  claimRejectedVisible: boolean;
  closingHeadline: string;
  closingMessage: string;
  completedRounds: CompletedRound[];
  currentCall: string;
  dominoDescription: string;
  dominoTitle: string;
  eventAccess: string;
  eventContact: string;
  eventDate: string;
  eventName: string;
  eventOrganizer: string;
  eventShortName: string;
  eventTagline: string;
  eventTime: string;
  eventVenue: string;
  gameType: string;
  nextCardColor: string;
  nextEventDate: string;
  nextEventVenue: string;
  nextGameInstruction: string;
  nextGameType: string;
  nextPrize: string;
  patternType: PatternType;
  pauseHeadline: string;
  pauseMessage: string;
  previousCalls: string[];
  previousScreen: ScreenState;
  prize: string;
  refreshmentsDescription: string;
  refreshmentsTitle: string;
  rejectedHeadline: string;
  rejectedMessage: string;
  roundNumber: number;
  screen: ScreenState;
  sponsor: string;
  sponsorLabel: string;
  welcomeMessage: string;
  winnerHeadline: string;
  winnerNames: string[];
  winnerTeam: string;
}

export interface CompletedRound {
  callCount: number;
  cardIdentifier: string;
  completedAt: string;
  gameType: string;
  prize: string;
  roundNumber: number;
  winnerNames: string[];
}

export interface BingoBall {
  call: string;
  letter: "B" | "I" | "N" | "G" | "O";
  number: number;
}

const getBingoLetter = (number: number): BingoBall["letter"] => {
  if (number <= 15) {
    return "B";
  }
  if (number <= 30) {
    return "I";
  }
  if (number <= 45) {
    return "N";
  }
  if (number <= 60) {
    return "G";
  }
  return "O";
};

export const BINGO_BALLS: BingoBall[] = Array.from(
  { length: 75 },
  (_, index) => {
    const number = index + 1;
    const letter = getBingoLetter(number);
    return { call: `${letter}-${number}`, letter, number };
  }
);

export type CallValidation =
  | { valid: true; call: string; number: number }
  | { valid: false; error: string };

const BINGO_CALL_PATTERN = /^(?:([BINGO])-?)?(\d{1,2})$/u;

export const validateBingoCall = (
  rawValue: string,
  calledNumbers: readonly string[] = []
): CallValidation => {
  const value = rawValue.trim().toUpperCase().replace(/\s+/gu, "");
  if (!value) {
    return { valid: false, error: "Enter a number from 1 to 75." };
  }

  const match = value.match(BINGO_CALL_PATTERN);
  if (!match) {
    return {
      valid: false,
      error: "Use a number such as 52 or a call such as G-52.",
    };
  }

  const number = Number.parseInt(match[2] ?? "", 10);
  if (number < 1 || number > 75) {
    return { valid: false, error: "Bingo calls must be between 1 and 75." };
  }

  const letter = getBingoLetter(number);
  if (match[1] && match[1] !== letter) {
    return {
      valid: false,
      error: `${number} belongs under ${letter}, so the valid call is ${letter}-${number}.`,
    };
  }

  const call = `${letter}-${number}`;
  if (calledNumbers.includes(call)) {
    return { valid: false, error: `${call} has already been called.` };
  }

  return { valid: true, call, number };
};

export type BingoChannelMessage =
  | { type: "snapshot"; snapshot: BingoSnapshot }
  | { type: "projector-heartbeat"; at: number };

export const isSnapshotMessage = (
  value: unknown
): value is Extract<BingoChannelMessage, { type: "snapshot" }> =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  value.type === "snapshot" &&
  "snapshot" in value;

export const isHeartbeatMessage = (
  value: unknown
): value is Extract<BingoChannelMessage, { type: "projector-heartbeat" }> =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  value.type === "projector-heartbeat" &&
  "at" in value &&
  typeof value.at === "number";

export const SAMPLE_EVENT_PRESET = {
  eventName: "Barrels Bingo Night",
  eventShortName: "Barrels",
  eventOrganizer: "Barrels Grenada",
  eventDate: "To be announced",
  eventTime: "7:00 PM",
  eventVenue: "Your venue",
  eventAccess: "Open to all players",
  eventTagline: "Good people. Great games. Unforgettable vibes.",
  eventContact: "games.barrels.gd",
  welcomeMessage:
    "Find your team. Take your seat. The games are about to begin.",
  cardsTitle: "Play your hand",
  cardsDescription: "Test your skills. Big prizes up for grabs.",
  dominoTitle: "Make every move count",
  dominoDescription: "Compete. Strategize. Take the win.",
  refreshmentsTitle: "Stay refreshed",
  refreshmentsDescription: "Stocked bar, drinks and water on sale.",
  prize: "$500",
  sponsor: "Barrels Grenada",
  nextEventDate: "To be announced",
  nextEventVenue: "Follow Barrels Grenada",
} as const;

export const DEFAULT_SNAPSHOT: BingoSnapshot = {
  screen: "welcome",
  previousScreen: "welcome",
  claimRejectedVisible: false,
  ...SAMPLE_EVENT_PRESET,
  roundNumber: 4,
  currentCall: "G-52",
  previousCalls: ["O-75", "O-71", "O-68", "O-66", "G-60", "G-57"],
  calledNumbers: [
    "B-1",
    "B-4",
    "B-7",
    "B-11",
    "B-14",
    "I-18",
    "I-20",
    "I-25",
    "I-29",
    "N-31",
    "N-34",
    "N-39",
    "N-41",
    "G-46",
    "G-48",
    "G-57",
    "G-60",
    "O-62",
    "O-64",
    "O-66",
    "O-68",
    "O-71",
    "O-75",
    "G-52",
  ],
  callsMade: 24,
  gameType: "Four Corners",
  patternType: "four-corners",
  nextGameInstruction: "Mark all four outside corners.",
  cardColor: "Ruby Red",
  cardMarker: "★",
  sponsorLabel: "Tonight's event is presented by",
  pauseHeadline: "Please hold your cards",
  pauseMessage: "The game will continue when the room is ready.",
  claimHeadline: "Verification in progress",
  claimMessage: "Please hold all cards while the claim is checked.",
  rejectedHeadline: "The game will continue",
  rejectedMessage: "Please hold your cards for the next call.",
  winnerHeadline: "Bingo!",
  winnerNames: ["Sample Player"],
  winnerTeam: "Team Nutmeg",
  cardIdentifier: "BGL-2408",
  nextGameType: "Full House",
  nextCardColor: "Golden Hour",
  nextPrize: "$1,000",
  closingHeadline: "More games are on the way",
  closingMessage: "Thank you for bringing the energy.",
  announcementHeadline: "A quick announcement",
  announcementMessage: "Please give the event team your attention.",
  announcementCountdown: "",
  completedRounds: [],
};

export const SCREEN_LABELS: Record<ScreenState, string> = {
  welcome: "Welcome",
  "event-details": "Event details",
  cards: "Cards tournament",
  domino: "Domino tournament",
  refreshments: "Bar & refreshments",
  "next-game": "Next game",
  "active-game": "Active game",
  paused: "Technical pause",
  "claim-review": "Claim verification",
  winner: "Winner",
  "between-games": "Between games / closing",
  announcement: "Announcement / intermission",
};

export const isScreenState = (value: unknown): value is ScreenState =>
  typeof value === "string" &&
  SCREEN_ORDER.some((screenState) => screenState === value);

export const readSnapshot = (): BingoSnapshot => {
  if (typeof window === "undefined") {
    return DEFAULT_SNAPSHOT;
  }

  const savedSnapshot = window.localStorage.getItem(BINGO_STORAGE_KEY);
  if (!savedSnapshot) {
    return DEFAULT_SNAPSHOT;
  }

  try {
    const parsedSnapshot = JSON.parse(savedSnapshot) as Partial<BingoSnapshot>;
    const screen = isScreenState(parsedSnapshot.screen)
      ? parsedSnapshot.screen
      : DEFAULT_SNAPSHOT.screen;
    const previousScreen = isScreenState(parsedSnapshot.previousScreen)
      ? parsedSnapshot.previousScreen
      : DEFAULT_SNAPSHOT.previousScreen;
    return {
      ...DEFAULT_SNAPSHOT,
      ...parsedSnapshot,
      screen,
      previousScreen,
    };
  } catch {
    return DEFAULT_SNAPSHOT;
  }
};

export const saveSnapshot = (snapshot: BingoSnapshot) => {
  window.localStorage.setItem(BINGO_STORAGE_KEY, JSON.stringify(snapshot));
  const channel = new BroadcastChannel(BINGO_CHANNEL);
  channel.postMessage({
    type: "snapshot",
    snapshot,
  } satisfies BingoChannelMessage);
  channel.close();
};
