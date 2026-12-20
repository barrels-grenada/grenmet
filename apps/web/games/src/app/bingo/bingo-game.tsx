"use client";

import {
  AudioLines,
  CalendarDays,
  CirclePause,
  Clock3,
  Dices,
  Layers3,
  MapPin,
  Martini,
  Megaphone,
  ShieldCheck,
  Star,
  Trophy,
  Users,
} from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useState } from "react";
import styles from "./bingo.module.css";
import type {
  BingoChannelMessage,
  BingoSnapshot,
  PatternType,
} from "./bingo-state";
import {
  BINGO_BALLS,
  BINGO_CHANNEL,
  BINGO_STORAGE_KEY,
  DEFAULT_SNAPSHOT,
  isSnapshotMessage,
  readSnapshot,
} from "./bingo-state";

const PATTERN_INDEXES: Record<PatternType, readonly number[]> = {
  "four-corners": [0, 4, 20, 24],
  "single-line": [10, 11, 12, 13, 14],
  "full-house": Array.from({ length: 25 }, (_, index) => index),
};

const PATTERN_CELLS = Array.from(
  { length: 25 },
  (_, index) => `pattern-cell-${index + 1}`
);

const CONFETTI = Array.from({ length: 36 }, (_, index) => ({
  id: `confetti-${index}`,
  left: `${(index * 37) % 100}%`,
  delay: `${(index % 9) * 0.1}s`,
  duration: `${2 + (index % 6) * 0.2}s`,
}));

interface ScreenProps {
  snapshot: BingoSnapshot;
}

const FrameHeader = ({
  snapshot,
  status = "Live event",
  showRound = true,
}: ScreenProps & { status?: string; showRound?: boolean }) => (
  <header className={styles.frameHeader}>
    <div className={styles.brand}>
      <span>{snapshot.eventShortName}</span>
      <strong>Bingo Live</strong>
    </div>
    <div className={styles.frameStatus}>
      <span className={styles.statusDot} />
      <span>{status}</span>
      {showRound ? (
        <>
          <i />
          <span>Round {snapshot.roundNumber.toString().padStart(2, "0")}</span>
        </>
      ) : null}
    </div>
  </header>
);

const SponsorFooter = ({ snapshot }: ScreenProps) => (
  <footer className={styles.sponsorFooter}>
    <span>{snapshot.sponsorLabel}</span>
    <strong>{snapshot.sponsor}</strong>
  </footer>
);

const PatternGrid = ({
  snapshot,
  compact = false,
}: ScreenProps & { compact?: boolean }) => {
  const activeCells = PATTERN_INDEXES[snapshot.patternType];
  return (
    <div
      aria-label={`Winning pattern: ${snapshot.gameType}`}
      className={`${styles.patternGrid} ${compact ? styles.patternCompact : ""}`}
      role="img"
    >
      {PATTERN_CELLS.map((cellId, index) => (
        <i
          className={activeCells.includes(index) ? styles.patternActive : ""}
          key={cellId}
        />
      ))}
    </div>
  );
};

const WelcomeScreen = ({ snapshot }: ScreenProps) => (
  <section className={`${styles.screen} ${styles.welcomeScreen}`}>
    <FrameHeader showRound={false} snapshot={snapshot} status="Doors open" />
    <div className={styles.welcomeContent}>
      <span className={styles.kicker}>{snapshot.eventOrganizer} presents</span>
      <h1>
        <span>{snapshot.eventShortName}</span>
        <strong>Bingo Live</strong>
      </h1>
      <p>{snapshot.welcomeMessage}</p>
      <div className={styles.welcomeMeta}>
        <span>
          <Clock3 aria-hidden="true" />
          {snapshot.eventDate} · {snapshot.eventTime}
        </span>
        <span>
          <MapPin aria-hidden="true" />
          {snapshot.eventVenue}
        </span>
        <span>
          <Users aria-hidden="true" />
          {snapshot.eventAccess}
        </span>
      </div>
    </div>
    <SponsorFooter snapshot={snapshot} />
  </section>
);

const EventDetailsScreen = ({ snapshot }: ScreenProps) => (
  <section className={`${styles.screen} ${styles.detailsScreen}`}>
    <FrameHeader
      showRound={false}
      snapshot={snapshot}
      status="Tonight's event"
    />
    <div className={styles.detailsLayout}>
      <div className={styles.detailsTitle}>
        <span className={styles.kicker}>Bingo feature game</span>
        <h1>{snapshot.eventName}</h1>
        <p>{snapshot.eventTagline}</p>
      </div>
      <div className={styles.detailsGrid}>
        <article>
          <CalendarDays aria-hidden="true" />
          <span>Date</span>
          <strong>{snapshot.eventDate}</strong>
        </article>
        <article>
          <Clock3 aria-hidden="true" />
          <span>Starts</span>
          <strong>{snapshot.eventTime}</strong>
        </article>
        <article>
          <MapPin aria-hidden="true" />
          <span>Venue</span>
          <strong>{snapshot.eventVenue}</strong>
        </article>
        <article className={styles.detailsPrize}>
          <Trophy aria-hidden="true" />
          <span>Bingo jackpot</span>
          <strong>{snapshot.prize}</strong>
        </article>
      </div>
      <div className={styles.accessBanner}>
        <Users aria-hidden="true" />
        <strong>{snapshot.eventAccess}</strong>
      </div>
    </div>
    <SponsorFooter snapshot={snapshot} />
  </section>
);

interface FeatureScreenProps extends ScreenProps {
  kind: "cards" | "domino" | "refreshments";
}

const FeatureScreen = ({ snapshot, kind }: FeatureScreenProps) => {
  const featureContent = {
    cards: {
      eyebrow: "Cards tournament",
      title: snapshot.cardsTitle,
      description: snapshot.cardsDescription,
      icon: <Layers3 aria-hidden="true" />,
      note: "Big prizes up for grabs",
    },
    domino: {
      eyebrow: "Domino tournament",
      title: snapshot.dominoTitle,
      description: snapshot.dominoDescription,
      icon: <Dices aria-hidden="true" />,
      note: "Compete · Strategize · Take the win",
    },
    refreshments: {
      eyebrow: "Bar & refreshments",
      title: snapshot.refreshmentsTitle,
      description: snapshot.refreshmentsDescription,
      icon: <Martini aria-hidden="true" />,
      note: "Enjoy responsibly",
    },
  } as const;
  const content = featureContent[kind];

  return (
    <section
      className={`${styles.screen} ${styles.featureScreen} ${styles[kind]}`}
    >
      <FrameHeader
        showRound={false}
        snapshot={snapshot}
        status={content.eyebrow}
      />
      <div className={styles.featureLayout}>
        <div className={styles.featureIcon}>{content.icon}</div>
        <span className={styles.kicker}>{content.eyebrow}</span>
        <h1>{content.title}</h1>
        <p>{content.description}</p>
        <strong className={styles.featureNote}>{content.note}</strong>
      </div>
      <SponsorFooter snapshot={snapshot} />
    </section>
  );
};

const NextGameScreen = ({ snapshot }: ScreenProps) => (
  <section className={`${styles.screen} ${styles.nextScreen}`}>
    <FrameHeader snapshot={snapshot} status="Get ready" />
    <div className={styles.nextLayout}>
      <div className={styles.nextIntro}>
        <span className={styles.kicker}>Game {snapshot.roundNumber}</span>
        <h1>Starting next</h1>
        <p>Check your card before the caller begins.</p>
      </div>
      <div className={styles.readyGrid}>
        <article className={styles.readyCard}>
          <span>Use this card</span>
          <div className={styles.cardSwatch}>
            <b>{snapshot.cardMarker}</b>
          </div>
          <strong>{snapshot.cardColor}</strong>
          <small>Match the name and symbol—not colour alone.</small>
        </article>
        <article className={styles.readyCard}>
          <span>Winning pattern</span>
          <PatternGrid snapshot={snapshot} />
          <strong>{snapshot.gameType}</strong>
          <small>{snapshot.nextGameInstruction}</small>
        </article>
        <article className={`${styles.readyCard} ${styles.prizeReadyCard}`}>
          <span>Prize</span>
          <Trophy aria-hidden="true" />
          <strong>{snapshot.prize}</strong>
          <small>First verified card wins.</small>
        </article>
      </div>
    </div>
    <div className={styles.readyBanner}>
      <span>Please hold your {snapshot.cardColor} card</span>
      <strong>Game begins shortly</strong>
    </div>
  </section>
);

const ActiveGameScreen = ({ snapshot }: ScreenProps) => {
  const [callLetter = "", callNumber = ""] = snapshot.currentCall.split("-");
  const hasCurrentCall = Boolean(callLetter && callNumber);

  return (
    <section className={`${styles.screen} ${styles.activeScreen}`}>
      <FrameHeader snapshot={snapshot} status="Caller is live" />
      <div className={styles.activeLayout}>
        <aside className={styles.callHistory}>
          <span className={styles.panelLabel}>Previous calls</span>
          <div>
            {snapshot.previousCalls.map((call) => (
              <b key={call}>{call}</b>
            ))}
          </div>
          <div className={styles.callsMade}>
            <strong>{snapshot.calledNumbers.length}</strong>
            <span>calls made</span>
          </div>
        </aside>
        <div className={styles.currentStage}>
          <span className={styles.currentLabel}>
            <AudioLines aria-hidden="true" />
            {hasCurrentCall ? "Current call" : "Waiting for first call"}
          </span>
          <div className={styles.currentBall}>
            {hasCurrentCall ? (
              <div className={styles.currentNumber}>
                <span>{callLetter}</span>
                <i />
                <strong>{callNumber}</strong>
              </div>
            ) : (
              <strong className={styles.awaitingCall}>Ready</strong>
            )}
          </div>
          <p>{hasCurrentCall ? "Called just now" : "Game is live"}</p>
        </div>
        <aside className={styles.gameSummary}>
          <article>
            <span className={styles.panelLabel}>Pattern</span>
            <PatternGrid compact snapshot={snapshot} />
            <strong>{snapshot.gameType}</strong>
          </article>
          <article>
            <span className={styles.panelLabel}>Card in play</span>
            <strong>
              {snapshot.cardMarker} {snapshot.cardColor}
            </strong>
          </article>
          <article className={styles.activePrize}>
            <span className={styles.panelLabel}>Prize</span>
            <strong>{snapshot.prize}</strong>
          </article>
        </aside>
      </div>
      <div className={styles.calledStrip}>
        {snapshot.calledNumbers.slice(-18).map((number) => (
          <span
            className={
              number === snapshot.currentCall ? styles.latestCalled : ""
            }
            key={number}
          >
            {number}
          </span>
        ))}
      </div>
    </section>
  );
};

const AnnouncementScreen = ({ snapshot }: ScreenProps) => (
  <section className={`${styles.screen} ${styles.announcementScreen}`}>
    <FrameHeader showRound={false} snapshot={snapshot} status="Announcement" />
    <div className={styles.announcementContent}>
      <div className={styles.announcementIcon}>
        <Megaphone aria-hidden="true" />
      </div>
      <span className={styles.kicker}>Event update</span>
      <h1>{snapshot.announcementHeadline}</h1>
      <p>{snapshot.announcementMessage}</p>
      {snapshot.announcementCountdown ? (
        <strong>{snapshot.announcementCountdown}</strong>
      ) : null}
    </div>
    <SponsorFooter snapshot={snapshot} />
  </section>
);

const PausedScreen = ({ snapshot }: ScreenProps) => (
  <section className={`${styles.screen} ${styles.pauseScreen}`}>
    <FrameHeader snapshot={snapshot} status="Game paused" />
    <div className={styles.faintGame}>
      <span>{snapshot.currentCall}</span>
      <div>{snapshot.previousCalls.join(" · ")}</div>
    </div>
    <div className={styles.pauseMessage}>
      <div className={styles.pauseIcon}>
        <CirclePause aria-hidden="true" />
      </div>
      <span className={styles.kicker}>A short pause</span>
      <h1>{snapshot.pauseHeadline}</h1>
      <p>{snapshot.pauseMessage}</p>
    </div>
    <SponsorFooter snapshot={snapshot} />
  </section>
);

const ClaimReviewScreen = ({ snapshot }: ScreenProps) => (
  <section className={`${styles.screen} ${styles.claimScreen}`}>
    <FrameHeader snapshot={snapshot} status="Game paused" />
    <div className={styles.claimReviewLayout}>
      <div className={styles.claimPanel}>
        <div className={styles.verificationIcon}>
          <ShieldCheck aria-hidden="true" />
        </div>
        <span className={styles.kicker}>Bingo claim received</span>
        <h1>{snapshot.claimHeadline}</h1>
        <p>{snapshot.claimMessage}</p>
        <div className={styles.verificationPulse}>
          <i />
          <i />
          <i />
        </div>
      </div>
      <div className={styles.verificationBoardShell}>
        <div className={styles.verificationBoardHeading}>
          <div>
            <span className={styles.panelLabel}>Numbers called</span>
            <strong>{snapshot.calledNumbers.length} of 75</strong>
          </div>
          <span>
            Latest <strong>{snapshot.currentCall || "—"}</strong>
          </span>
        </div>
        <div
          className={`${styles.numberBoard} ${styles.verificationNumberBoard}`}
        >
          {(["B", "I", "N", "G", "O"] as const).map((letter) => (
            <div className={styles.numberColumn} key={letter}>
              <strong>{letter}</strong>
              <div>
                {BINGO_BALLS.filter((ball) => ball.letter === letter).map(
                  (ball) => (
                    <span
                      className={[
                        snapshot.calledNumbers.includes(ball.call)
                          ? styles.numberCalled
                          : "",
                        snapshot.currentCall === ball.call
                          ? styles.numberCurrent
                          : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      key={ball.call}
                    >
                      {ball.number}
                    </span>
                  )
                )}
              </div>
            </div>
          ))}
        </div>
        <p>Audience check: highlighted numbers have already been called.</p>
      </div>
    </div>
    <SponsorFooter snapshot={snapshot} />
  </section>
);

const WinnerScreen = ({ snapshot }: ScreenProps) => {
  const winnerLabel =
    snapshot.winnerNames.length > 1 ? "Winners confirmed" : "Winner confirmed";

  return (
    <section className={`${styles.screen} ${styles.winnerScreen}`}>
      <div aria-hidden="true" className={styles.confetti}>
        {CONFETTI.map((piece) => (
          <i
            key={piece.id}
            style={
              {
                "--left": piece.left,
                "--delay": piece.delay,
                "--duration": piece.duration,
              } as CSSProperties
            }
          />
        ))}
      </div>
      <FrameHeader snapshot={snapshot} status={winnerLabel} />
      <div className={styles.winnerContent}>
        <div className={styles.winnerTrophy}>
          <Trophy aria-hidden="true" />
        </div>
        <span className={styles.kicker}>{winnerLabel}</span>
        <h1>{snapshot.winnerHeadline}</h1>
        <div className={styles.winnerNames}>
          {snapshot.winnerNames.map((winnerName) => (
            <strong key={winnerName}>{winnerName}</strong>
          ))}
        </div>
        <p>{snapshot.winnerTeam}</p>
        <div className={styles.winnerFacts}>
          <span>
            <small>Card</small>
            <strong>{snapshot.cardIdentifier}</strong>
          </span>
          <span>
            <small>Pattern</small>
            <strong>{snapshot.gameType}</strong>
          </span>
          <span>
            <small>Prize</small>
            <strong>{snapshot.prize}</strong>
          </span>
        </div>
      </div>
      <SponsorFooter snapshot={snapshot} />
    </section>
  );
};

const BetweenGamesScreen = ({ snapshot }: ScreenProps) => (
  <section className={`${styles.screen} ${styles.betweenScreen}`}>
    <FrameHeader snapshot={snapshot} status="Round complete" />
    <div className={styles.betweenLayout}>
      <div className={styles.thankYou}>
        <Star aria-hidden="true" />
        <span className={styles.kicker}>Thank you for playing</span>
        <h1>{snapshot.closingHeadline}</h1>
        <p>
          {snapshot.closingMessage} <strong>{snapshot.sponsor}</strong>.
        </p>
      </div>
      <div className={styles.upNext}>
        <span className={styles.panelLabel}>Up next</span>
        <div className={styles.nextGameRow}>
          <span>
            <small>Game</small>
            <strong>{snapshot.nextGameType}</strong>
          </span>
          <span>
            <small>Card</small>
            <strong>{snapshot.nextCardColor}</strong>
          </span>
          <span>
            <small>Prize</small>
            <strong>{snapshot.nextPrize}</strong>
          </span>
        </div>
        <div className={styles.nextEvent}>
          <span className={styles.panelLabel}>Next event</span>
          <strong>
            <CalendarDays aria-hidden="true" />
            {snapshot.nextEventDate}
          </strong>
          <p>
            <MapPin aria-hidden="true" />
            {snapshot.nextEventVenue}
          </p>
        </div>
      </div>
    </div>
  </section>
);

const ClaimRejectedOverlay = ({ snapshot }: ScreenProps) => (
  <div className={styles.rejectedBackdrop}>
    <div className={styles.rejectedPanel}>
      <span className={styles.kicker}>Claim not confirmed</span>
      <h2>{snapshot.rejectedHeadline}</h2>
      <p>{snapshot.rejectedMessage}</p>
    </div>
  </div>
);

const ScreenRouter = ({ snapshot }: ScreenProps) => {
  switch (snapshot.screen) {
    case "event-details":
      return <EventDetailsScreen snapshot={snapshot} />;
    case "cards":
      return <FeatureScreen kind="cards" snapshot={snapshot} />;
    case "domino":
      return <FeatureScreen kind="domino" snapshot={snapshot} />;
    case "refreshments":
      return <FeatureScreen kind="refreshments" snapshot={snapshot} />;
    case "next-game":
      return <NextGameScreen snapshot={snapshot} />;
    case "active-game":
      return <ActiveGameScreen snapshot={snapshot} />;
    case "announcement":
      return <AnnouncementScreen snapshot={snapshot} />;
    case "paused":
      return <PausedScreen snapshot={snapshot} />;
    case "claim-review":
      return <ClaimReviewScreen snapshot={snapshot} />;
    case "winner":
      return <WinnerScreen snapshot={snapshot} />;
    case "between-games":
      return <BetweenGamesScreen snapshot={snapshot} />;
    default:
      return <WelcomeScreen snapshot={snapshot} />;
  }
};

export const BingoGame = () => {
  const [snapshot, setSnapshot] = useState(DEFAULT_SNAPSHOT);

  useEffect(() => {
    setSnapshot(readSnapshot());
    const channel = new BroadcastChannel(BINGO_CHANNEL);
    channel.addEventListener(
      "message",
      (event: MessageEvent<BingoChannelMessage | BingoSnapshot>) => {
        if (isSnapshotMessage(event.data)) {
          setSnapshot(event.data.snapshot);
          return;
        }
        if (
          typeof event.data === "object" &&
          event.data !== null &&
          "screen" in event.data
        ) {
          setSnapshot(event.data as BingoSnapshot);
        }
      }
    );
    const sendHeartbeat = () => {
      channel.postMessage({
        type: "projector-heartbeat",
        at: Date.now(),
      } satisfies BingoChannelMessage);
    };
    sendHeartbeat();
    const heartbeatInterval = window.setInterval(sendHeartbeat, 2000);
    const handleStorage = (event: StorageEvent) => {
      if (event.key === BINGO_STORAGE_KEY) {
        setSnapshot(readSnapshot());
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => {
      window.clearInterval(heartbeatInterval);
      channel.close();
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  return (
    <div className={styles.projector} data-bingo-app>
      <div className={styles.safeFrame}>
        <ScreenRouter key={snapshot.screen} snapshot={snapshot} />
        {snapshot.claimRejectedVisible ? (
          <ClaimRejectedOverlay snapshot={snapshot} />
        ) : null}
      </div>
      <output className={styles.screenReaderStatus}>
        Projector state: {snapshot.screen}
      </output>
    </div>
  );
};
