"use client";

import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  ExternalLink,
  Eye,
  EyeOff,
  History,
  MonitorUp,
  Play,
  Radio,
  RotateCcw,
  Send,
  Undo2,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import type { ChangeEvent, FormEvent, ReactNode } from "react";
import { useEffect, useId, useRef, useState } from "react";
import type {
  BingoChannelMessage,
  BingoSnapshot,
  CallValidation,
  PatternType,
  ScreenState,
} from "../bingo-state";
import {
  BINGO_BALLS,
  BINGO_CHANNEL,
  DEFAULT_SNAPSHOT,
  isHeartbeatMessage,
  isSnapshotMessage,
  readSnapshot,
  SCREEN_GROUPS,
  SCREEN_LABELS,
  saveSnapshot,
  validateBingoCall,
} from "../bingo-state";
import styles from "./control.module.css";

interface FieldProps {
  label: string;
  multiline?: boolean;
  onChange: (value: string) => void;
  value: string;
  wide?: boolean;
}

const Field = ({
  label,
  value,
  onChange,
  multiline = false,
  wide = false,
}: FieldProps) => {
  const fieldId = useId();

  return (
    <label className={wide ? styles.wideField : undefined} htmlFor={fieldId}>
      <span>{label}</span>
      {multiline ? (
        <textarea
          id={fieldId}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
            onChange(event.target.value)
          }
          rows={3}
          value={value}
        />
      ) : (
        <input
          id={fieldId}
          onChange={(event: ChangeEvent<HTMLInputElement>) =>
            onChange(event.target.value)
          }
          value={value}
        />
      )}
    </label>
  );
};

const ControlSection = ({
  id,
  title,
  description,
  children,
  collapsible = false,
  defaultOpen = false,
}: {
  id?: string;
  title: string;
  description: string;
  children: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
}) => {
  const heading = (
    <div className={styles.sectionHeading}>
      <div>
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
      {collapsible ? <ChevronDown aria-hidden="true" /> : null}
    </div>
  );

  if (collapsible) {
    return (
      <details
        className={`${styles.controlSection} ${styles.collapsibleSection}`}
        id={id}
        open={defaultOpen || undefined}
      >
        <summary>{heading}</summary>
        <div className={styles.sectionBody}>{children}</div>
      </details>
    );
  }

  return (
    <section className={styles.controlSection} id={id}>
      {heading}
      {children}
    </section>
  );
};

const getConnectionLabel = (ready: boolean, connected: boolean) => {
  if (!ready) {
    return "Connecting";
  }
  return connected ? "Projector connected" : "Projector not detected";
};

const CallFeedback = ({
  error,
  preview,
}: {
  error: string;
  preview: CallValidation | null;
}) => {
  const validationError =
    error || (preview && !preview.valid ? preview.error : "");
  if (validationError) {
    return (
      <p className={styles.callError}>
        <AlertCircle aria-hidden="true" />
        {validationError}
      </p>
    );
  }
  if (preview?.valid) {
    return (
      <p className={styles.callPreview}>
        Next valid call: <strong>{preview.call}</strong>
      </p>
    );
  }
  return null;
};

const OperatorNumberBoard = ({
  snapshot,
  onSelect,
  onReview,
}: {
  snapshot: BingoSnapshot;
  onSelect: (number: number) => void;
  onReview: () => void;
}) => (
  <div className={styles.operatorNumberBoard}>
    <div className={styles.operatorNumberHeading}>
      <div>
        <strong>75-ball caller board</strong>
        <span>Select an uncalled number, then send it.</span>
      </div>
      <button onClick={onReview} type="button">
        <Eye aria-hidden="true" />
        Show verification board
      </button>
    </div>
    <div className={styles.operatorNumberColumns}>
      {(["B", "I", "N", "G", "O"] as const).map((letter) => (
        <div key={letter}>
          <strong>{letter}</strong>
          <div>
            {BINGO_BALLS.filter((ball) => ball.letter === letter).map(
              (ball) => {
                const isCalled = snapshot.calledNumbers.includes(ball.call);
                const isCurrent = snapshot.currentCall === ball.call;
                const className = [
                  isCalled ? styles.operatorNumberCalled : "",
                  isCurrent ? styles.operatorNumberCurrent : "",
                ]
                  .filter(Boolean)
                  .join(" ");
                return (
                  <button
                    className={className}
                    disabled={isCalled}
                    key={ball.call}
                    onClick={() => onSelect(ball.number)}
                    type="button"
                  >
                    {ball.number}
                  </button>
                );
              }
            )}
          </div>
        </div>
      ))}
    </div>
  </div>
);

export const BingoControl = () => {
  const [snapshot, setSnapshot] = useState(DEFAULT_SNAPSHOT);
  const [nextCall, setNextCall] = useState(DEFAULT_SNAPSHOT.currentCall);
  const [isReady, setIsReady] = useState(false);
  const [showNewGameConfirmation, setShowNewGameConfirmation] = useState(false);
  const [lastProjectorHeartbeat, setLastProjectorHeartbeat] = useState<
    number | null
  >(null);
  const [connectionTick, setConnectionTick] = useState(Date.now());
  const [callError, setCallError] = useState("");
  const [lastAction, setLastAction] = useState("");
  const snapshotRef = useRef(DEFAULT_SNAPSHOT);

  useEffect(() => {
    const savedSnapshot = readSnapshot();
    snapshotRef.current = savedSnapshot;
    setSnapshot(savedSnapshot);
    setIsReady(true);
    const channel = new BroadcastChannel(BINGO_CHANNEL);
    const handleMessage = (
      event: MessageEvent<BingoChannelMessage | BingoSnapshot>
    ) => {
      if (isHeartbeatMessage(event.data)) {
        setLastProjectorHeartbeat(event.data.at);
        return;
      }
      if (isSnapshotMessage(event.data)) {
        snapshotRef.current = event.data.snapshot;
        setSnapshot(event.data.snapshot);
      }
    };
    channel.addEventListener("message", handleMessage);
    const connectionInterval = window.setInterval(
      () => setConnectionTick(Date.now()),
      1000
    );
    return () => {
      window.clearInterval(connectionInterval);
      channel.removeEventListener("message", handleMessage);
      channel.close();
    };
  }, []);

  const projectorConnected =
    lastProjectorHeartbeat !== null &&
    connectionTick - lastProjectorHeartbeat < 5000;

  useEffect(() => {
    if (!lastAction) {
      return;
    }
    const noticeTimeout = window.setTimeout(() => setLastAction(""), 4500);
    return () => window.clearTimeout(noticeTimeout);
  }, [lastAction]);

  const commitSnapshot = (nextSnapshot: BingoSnapshot) => {
    snapshotRef.current = nextSnapshot;
    setSnapshot(nextSnapshot);
    saveSnapshot(nextSnapshot);
  };

  const updateSnapshot = (patch: Partial<BingoSnapshot>) => {
    commitSnapshot({ ...snapshotRef.current, ...patch });
  };

  const setScreen = (screen: ScreenState) => {
    const currentSnapshot = snapshotRef.current;
    updateSnapshot({
      previousScreen: currentSnapshot.screen,
      screen,
      claimRejectedVisible: false,
    });
    setLastAction(`Projector showing ${SCREEN_LABELS[screen]}.`);
  };

  const updateField =
    <Key extends keyof BingoSnapshot>(key: Key) =>
    (value: string) => {
      updateSnapshot({ [key]: value } as Pick<BingoSnapshot, Key>);
    };

  const updateNumberField = (key: "roundNumber") => (value: string) => {
    const parsedValue = Number.parseInt(value, 10);
    if (Number.isFinite(parsedValue) && parsedValue >= 0) {
      updateSnapshot({ [key]: parsedValue });
    }
  };

  const callNumber = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const currentSnapshot = snapshotRef.current;
    const validation = validateBingoCall(
      nextCall,
      currentSnapshot.calledNumbers
    );
    if (!validation.valid) {
      setCallError(validation.error);
      return;
    }
    const normalizedCall = validation.call;
    const calledNumbers = [...currentSnapshot.calledNumbers, normalizedCall];
    const previousCalls = calledNumbers.slice(0, -1).reverse().slice(0, 6);
    updateSnapshot({
      previousScreen: currentSnapshot.screen,
      screen: "active-game",
      currentCall: normalizedCall,
      previousCalls,
      calledNumbers,
      callsMade: calledNumbers.length,
      claimRejectedVisible: false,
    });
    setNextCall("");
    setCallError("");
    setLastAction(`${normalizedCall} sent to the projector.`);
  };

  const undoLastCall = () => {
    const currentSnapshot = snapshotRef.current;
    if (currentSnapshot.calledNumbers.length < 1) {
      return;
    }
    const removedCall = currentSnapshot.calledNumbers.at(-1) ?? "";
    const calledNumbers = currentSnapshot.calledNumbers.slice(0, -1);
    const currentCall = calledNumbers.at(-1) ?? "";
    updateSnapshot({
      currentCall,
      calledNumbers,
      previousCalls: calledNumbers.slice(0, -1).reverse().slice(0, 6),
      callsMade: calledNumbers.length,
    });
    setNextCall(removedCall);
    setCallError("");
    setLastAction(`${removedCall} removed from the call sequence.`);
  };

  const startNewGame = () => {
    const currentSnapshot = snapshotRef.current;
    updateSnapshot({
      previousScreen: currentSnapshot.screen,
      screen: "active-game",
      currentCall: "",
      previousCalls: [],
      calledNumbers: [],
      callsMade: 0,
      claimRejectedVisible: false,
      winnerNames: [],
      winnerTeam: "",
      cardIdentifier: "",
    });
    setNextCall("");
    setShowNewGameConfirmation(false);
    setCallError("");
    setLastAction(
      `Round ${currentSnapshot.roundNumber} started with no calls.`
    );
  };

  const showRejectedClaim = () => {
    const currentSnapshot = snapshotRef.current;
    updateSnapshot({
      previousScreen: currentSnapshot.screen,
      screen: "active-game",
      claimRejectedVisible: true,
    });
    setLastAction("Claim not confirmed. Active game restored.");
  };

  const reviewClaim = () => {
    setScreen("claim-review");
    setLastAction("Claim review shown. The game is paused.");
  };

  const canConfirmWinner =
    snapshot.screen === "claim-review" &&
    snapshot.winnerNames.length > 0 &&
    Boolean(snapshot.cardIdentifier.trim());
  const confirmWinner = () => {
    if (!canConfirmWinner) {
      return;
    }
    setScreen("winner");
    setLastAction("Winner confirmed and celebration shown.");
  };

  const completeRound = () => {
    const currentSnapshot = snapshotRef.current;
    const completedRound = {
      roundNumber: currentSnapshot.roundNumber,
      gameType: currentSnapshot.gameType,
      winnerNames: currentSnapshot.winnerNames,
      cardIdentifier: currentSnapshot.cardIdentifier,
      prize: currentSnapshot.prize,
      callCount: currentSnapshot.calledNumbers.length,
      completedAt: new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      }),
    };
    updateSnapshot({
      screen: "between-games",
      previousScreen: currentSnapshot.screen,
      completedRounds: [
        ...currentSnapshot.completedRounds.filter(
          (round) => round.roundNumber !== currentSnapshot.roundNumber
        ),
        completedRound,
      ],
    });
    setLastAction(`Round ${currentSnapshot.roundNumber} completed and saved.`);
  };

  const prepareNextRound = () => {
    const currentSnapshot = snapshotRef.current;
    updateSnapshot({
      previousScreen: currentSnapshot.screen,
      screen: "next-game",
      roundNumber: currentSnapshot.roundNumber + 1,
      gameType: currentSnapshot.nextGameType,
      cardColor: currentSnapshot.nextCardColor,
      prize: currentSnapshot.nextPrize,
      currentCall: "",
      previousCalls: [],
      calledNumbers: [],
      callsMade: 0,
      winnerNames: [],
      winnerTeam: "",
      cardIdentifier: "",
      claimRejectedVisible: false,
    });
    setNextCall("");
    setCallError("");
    setLastAction(
      `Round ${currentSnapshot.roundNumber + 1} is ready to review.`
    );
  };

  const resetEvent = () => {
    commitSnapshot(DEFAULT_SNAPSHOT);
    setNextCall(DEFAULT_SNAPSHOT.currentCall);
    setCallError("");
    setLastAction("Demo event restored.");
  };

  const openEditor = (id: string) => {
    const section = document.getElementById(id);
    if (section instanceof HTMLDetailsElement) {
      section.open = true;
    }
    section?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const callPreview = nextCall
    ? validateBingoCall(nextCall, snapshot.calledNumbers)
    : null;

  return (
    <div className={styles.controlApp} data-bingo-control>
      <header className={styles.controlHeader}>
        <div>
          <span>Barrels Bingo</span>
          <h1>Projector control</h1>
        </div>
        <div className={styles.headerActions}>
          <span
            className={`${styles.syncStatus} ${
              projectorConnected ? styles.syncConnected : styles.syncOffline
            }`}
          >
            <i />
            <Radio aria-hidden="true" />
            {getConnectionLabel(isReady, projectorConnected)}
          </span>
          <Link className={styles.openProjector} href="/bingo" target="_blank">
            <MonitorUp aria-hidden="true" />
            Open projector
            <ExternalLink aria-hidden="true" />
          </Link>
        </div>
      </header>
      {lastAction ? (
        <div aria-live="polite" className={styles.actionNotice}>
          <CheckCircle2 aria-hidden="true" />
          {lastAction}
        </div>
      ) : null}

      <div className={styles.controlGrid}>
        <div className={styles.mainControls}>
          <ControlSection
            description="Only the selected state is shown on the audience display."
            id="projector-state"
            title="Projector state"
          >
            <div className={styles.stateGroups}>
              {SCREEN_GROUPS.map((group) => (
                <div className={styles.stateGroup} key={group.label}>
                  <h3>{group.label}</h3>
                  <div className={styles.stateGrid}>
                    {group.screens.map((screenState) => (
                      <button
                        className={
                          snapshot.screen === screenState
                            ? styles.activeState
                            : ""
                        }
                        disabled={
                          screenState === "winner" &&
                          snapshot.screen !== "winner" &&
                          !canConfirmWinner
                        }
                        key={screenState}
                        onClick={() => setScreen(screenState)}
                        type="button"
                      >
                        {SCREEN_LABELS[screenState]}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <button
              className={styles.previousButton}
              onClick={() => setScreen(snapshot.previousScreen)}
              type="button"
            >
              <ArrowLeft aria-hidden="true" />
              Return to {SCREEN_LABELS[snapshot.previousScreen]}
            </button>
          </ControlSection>

          <ControlSection
            description="Advance calls and handle claims without exposing operator details."
            id="live-actions"
            title="Live game actions"
          >
            <div className={styles.newGameBar}>
              <div>
                <strong>Begin a clean round</strong>
                <span>
                  Keeps the configured card, pattern and prize. Clears all
                  called numbers.
                </span>
              </div>
              {showNewGameConfirmation ? (
                <div className={styles.newGameButtons}>
                  <button
                    className={styles.cancelNewGame}
                    onClick={() => setShowNewGameConfirmation(false)}
                    type="button"
                  >
                    Cancel
                  </button>
                  <button onClick={startNewGame} type="button">
                    <Play aria-hidden="true" />
                    Confirm start
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => setShowNewGameConfirmation(true)}
                  type="button"
                >
                  <Play aria-hidden="true" />
                  Start new Bingo game
                </button>
              )}
            </div>
            <form className={styles.callForm} onSubmit={callNumber}>
              <label>
                <span>Next called number</span>
                <input
                  autoComplete="off"
                  inputMode="numeric"
                  onChange={(event) => {
                    setNextCall(event.target.value);
                    setCallError("");
                  }}
                  placeholder="52 or G-52"
                  value={nextCall}
                />
              </label>
              <button type="submit">
                <Send aria-hidden="true" />
                Send to projector
              </button>
            </form>
            <CallFeedback error={callError} preview={callPreview} />
            <OperatorNumberBoard
              onReview={reviewClaim}
              onSelect={(number) => {
                setNextCall(number.toString());
                setCallError("");
              }}
              snapshot={snapshot}
            />
            <div className={styles.correctionActions}>
              <button onClick={undoLastCall} type="button">
                <Undo2 aria-hidden="true" />
                Undo last call
              </button>
              <span>
                Last called: <strong>{snapshot.currentCall}</strong> ·{" "}
                {snapshot.calledNumbers.length} numbers visible
              </span>
            </div>
            <div className={styles.claimActions}>
              <button onClick={reviewClaim} type="button">
                <Eye aria-hidden="true" />
                Review claim
              </button>
              <button
                className={styles.confirmButton}
                disabled={!canConfirmWinner}
                onClick={confirmWinner}
                type="button"
              >
                <CheckCircle2 aria-hidden="true" />
                Confirm winner
              </button>
              <button
                className={styles.rejectButton}
                disabled={snapshot.screen !== "claim-review"}
                onClick={showRejectedClaim}
                type="button"
              >
                <XCircle aria-hidden="true" />
                Claim not confirmed
              </button>
              {snapshot.claimRejectedVisible ? (
                <button
                  className={styles.dismissButton}
                  onClick={() =>
                    updateSnapshot({ claimRejectedVisible: false })
                  }
                  type="button"
                >
                  <EyeOff aria-hidden="true" />
                  Dismiss message
                </button>
              ) : null}
            </div>
            {snapshot.screen === "claim-review" ? (
              <div className={styles.claimVerificationFields}>
                <div className={styles.claimVerificationHeading}>
                  <ClipboardCheck aria-hidden="true" />
                  <div>
                    <strong>Verification details required</strong>
                    <span>
                      Add at least one winner name and the card identifier
                      before confirming.
                    </span>
                  </div>
                </div>
                <div className={styles.fieldGrid}>
                  <Field
                    label="Winner names (comma separated)"
                    onChange={(value) =>
                      updateSnapshot({
                        winnerNames: value
                          .split(",")
                          .map((name) => name.trim())
                          .filter(Boolean),
                      })
                    }
                    value={snapshot.winnerNames.join(", ")}
                  />
                  <Field
                    label="Card identifier"
                    onChange={updateField("cardIdentifier")}
                    value={snapshot.cardIdentifier}
                  />
                  <Field
                    label="Team / department (optional)"
                    onChange={updateField("winnerTeam")}
                    value={snapshot.winnerTeam}
                    wide
                  />
                </div>
              </div>
            ) : null}
            <div className={styles.roundActions}>
              <button
                disabled={snapshot.screen !== "winner"}
                onClick={completeRound}
                type="button"
              >
                <History aria-hidden="true" />
                End and save round
              </button>
              <button
                disabled={snapshot.screen !== "between-games"}
                onClick={prepareNextRound}
                type="button"
              >
                <Play aria-hidden="true" />
                Prepare next round
              </button>
            </div>
          </ControlSection>

          <ControlSection
            collapsible
            description="A general-purpose audience update or timed intermission."
            id="announcement-editor"
            title="Announcement / intermission view"
          >
            <div className={styles.fieldGrid}>
              <Field
                label="Headline"
                onChange={updateField("announcementHeadline")}
                value={snapshot.announcementHeadline}
                wide
              />
              <Field
                label="Message"
                multiline
                onChange={updateField("announcementMessage")}
                value={snapshot.announcementMessage}
                wide
              />
              <Field
                label="Countdown or return time (optional)"
                onChange={updateField("announcementCountdown")}
                value={snapshot.announcementCountdown}
                wide
              />
            </div>
          </ControlSection>

          <ControlSection
            collapsible
            description="Shared identity used across every audience view."
            id="event-setup"
            title="Event setup"
          >
            <div className={styles.fieldGrid}>
              <Field
                label="Event name"
                onChange={updateField("eventName")}
                value={snapshot.eventName}
              />
              <Field
                label="Short display name"
                onChange={updateField("eventShortName")}
                value={snapshot.eventShortName}
              />
              <Field
                label="Organizer"
                onChange={updateField("eventOrganizer")}
                value={snapshot.eventOrganizer}
                wide
              />
              <Field
                label="Event date"
                onChange={updateField("eventDate")}
                value={snapshot.eventDate}
              />
              <Field
                label="Start time"
                onChange={updateField("eventTime")}
                value={snapshot.eventTime}
              />
              <Field
                label="Venue"
                onChange={updateField("eventVenue")}
                value={snapshot.eventVenue}
              />
              <Field
                label="Contact"
                onChange={updateField("eventContact")}
                value={snapshot.eventContact}
              />
              <Field
                label="Sponsor label"
                onChange={updateField("sponsorLabel")}
                value={snapshot.sponsorLabel}
              />
              <Field
                label="Sponsor name"
                onChange={updateField("sponsor")}
                value={snapshot.sponsor}
              />
            </div>
          </ControlSection>

          <ControlSection
            collapsible
            description="The opening audience screen before activities begin."
            id="welcome-editor"
            title="Welcome view"
          >
            <div className={styles.fieldGrid}>
              <Field
                label="Welcome message"
                multiline
                onChange={updateField("welcomeMessage")}
                value={snapshot.welcomeMessage}
                wide
              />
              <Field
                label="Date shown"
                onChange={updateField("eventDate")}
                value={snapshot.eventDate}
              />
              <Field
                label="Time shown"
                onChange={updateField("eventTime")}
                value={snapshot.eventTime}
              />
              <Field
                label="Venue shown"
                onChange={updateField("eventVenue")}
                value={snapshot.eventVenue}
              />
              <Field
                label="Access note"
                onChange={updateField("eventAccess")}
                value={snapshot.eventAccess}
              />
            </div>
          </ControlSection>

          <ControlSection
            collapsible
            description="Event overview and the highlighted Bingo prize."
            id="event-details-editor"
            title="Event details view"
          >
            <div className={styles.fieldGrid}>
              <Field
                label="Event tagline"
                multiline
                onChange={updateField("eventTagline")}
                value={snapshot.eventTagline}
                wide
              />
              <Field
                label="Bingo jackpot"
                onChange={updateField("prize")}
                value={snapshot.prize}
              />
              <Field
                label="Admission / audience note"
                onChange={updateField("eventAccess")}
                value={snapshot.eventAccess}
              />
            </div>
          </ControlSection>

          <ControlSection
            collapsible
            description="Copy for the three non-Bingo activity screens."
            id="activities-editor"
            title="Cards, domino and refreshments views"
          >
            <div className={styles.viewFields}>
              <h3>Cards tournament</h3>
              <div className={styles.fieldGrid}>
                <Field
                  label="Headline"
                  onChange={updateField("cardsTitle")}
                  value={snapshot.cardsTitle}
                />
                <Field
                  label="Description"
                  multiline
                  onChange={updateField("cardsDescription")}
                  value={snapshot.cardsDescription}
                />
              </div>
              <h3>Domino tournament</h3>
              <div className={styles.fieldGrid}>
                <Field
                  label="Headline"
                  onChange={updateField("dominoTitle")}
                  value={snapshot.dominoTitle}
                />
                <Field
                  label="Description"
                  multiline
                  onChange={updateField("dominoDescription")}
                  value={snapshot.dominoDescription}
                />
              </div>
              <h3>Bar & refreshments</h3>
              <div className={styles.fieldGrid}>
                <Field
                  label="Headline"
                  onChange={updateField("refreshmentsTitle")}
                  value={snapshot.refreshmentsTitle}
                />
                <Field
                  label="Description"
                  multiline
                  onChange={updateField("refreshmentsDescription")}
                  value={snapshot.refreshmentsDescription}
                />
              </div>
            </div>
          </ControlSection>

          <ControlSection
            collapsible
            description="Everything players must know before the caller starts."
            id="next-game-editor"
            title="Next game view"
          >
            <div className={styles.fieldGrid}>
              <Field
                label="Round number"
                onChange={updateNumberField("roundNumber")}
                value={snapshot.roundNumber.toString()}
              />
              <Field
                label="Game / winning pattern name"
                onChange={updateField("gameType")}
                value={snapshot.gameType}
              />
              <label>
                <span>Pattern visual</span>
                <select
                  onChange={(event) =>
                    updateSnapshot({
                      patternType: event.target.value as PatternType,
                    })
                  }
                  value={snapshot.patternType}
                >
                  <option value="four-corners">Four corners</option>
                  <option value="single-line">Single line</option>
                  <option value="full-house">Full house</option>
                </select>
              </label>
              <Field
                label="Game instruction"
                multiline
                onChange={updateField("nextGameInstruction")}
                value={snapshot.nextGameInstruction}
              />
              <Field
                label="Card name / colour"
                onChange={updateField("cardColor")}
                value={snapshot.cardColor}
              />
              <Field
                label="Card symbol"
                onChange={updateField("cardMarker")}
                value={snapshot.cardMarker}
              />
              <Field
                label="Prize"
                onChange={updateField("prize")}
                value={snapshot.prize}
                wide
              />
            </div>
          </ControlSection>

          <ControlSection
            collapsible
            description="Live values used by the main projector board. Lists are comma separated."
            id="active-game-editor"
            title="Active game view"
          >
            <div className={styles.fieldGrid}>
              <Field
                label="Current call"
                onChange={updateField("currentCall")}
                value={snapshot.currentCall}
              />
              <div className={styles.derivedField}>
                <span>Calls made</span>
                <strong>{snapshot.calledNumbers.length}</strong>
                <small>Calculated from the called-number list</small>
              </div>
              <Field
                label="Previous calls"
                onChange={(value) =>
                  updateSnapshot({
                    previousCalls: value
                      .split(",")
                      .map((call) => call.trim().toUpperCase())
                      .filter(Boolean),
                  })
                }
                value={snapshot.previousCalls.join(", ")}
                wide
              />
              <Field
                label="Called-number strip"
                multiline
                onChange={(value) => {
                  const calledNumbers = value
                    .split(",")
                    .map((call) => call.trim().toUpperCase())
                    .filter(Boolean);
                  updateSnapshot({
                    calledNumbers,
                    callsMade: calledNumbers.length,
                  });
                }}
                value={snapshot.calledNumbers.join(", ")}
                wide
              />
            </div>
          </ControlSection>

          <ControlSection
            collapsible
            description="Audience-safe copy for interruptions and claim handling."
            id="interventions-editor"
            title="Pause and claim views"
          >
            <div className={styles.viewFields}>
              <h3>Technical pause</h3>
              <div className={styles.fieldGrid}>
                <Field
                  label="Headline"
                  onChange={updateField("pauseHeadline")}
                  value={snapshot.pauseHeadline}
                />
                <Field
                  label="Message"
                  multiline
                  onChange={updateField("pauseMessage")}
                  value={snapshot.pauseMessage}
                />
              </div>
              <h3>Claim verification</h3>
              <div className={styles.fieldGrid}>
                <Field
                  label="Headline"
                  onChange={updateField("claimHeadline")}
                  value={snapshot.claimHeadline}
                />
                <Field
                  label="Message"
                  multiline
                  onChange={updateField("claimMessage")}
                  value={snapshot.claimMessage}
                />
              </div>
              <h3>Claim not confirmed overlay</h3>
              <div className={styles.fieldGrid}>
                <Field
                  label="Headline"
                  onChange={updateField("rejectedHeadline")}
                  value={snapshot.rejectedHeadline}
                />
                <Field
                  label="Message"
                  multiline
                  onChange={updateField("rejectedMessage")}
                  value={snapshot.rejectedMessage}
                />
              </div>
            </div>
          </ControlSection>

          <ControlSection
            collapsible
            description="Supports one or several winners, plus optional verification details."
            id="winner-editor"
            title="Winner view"
          >
            <div className={styles.fieldGrid}>
              <Field
                label="Winner headline"
                onChange={updateField("winnerHeadline")}
                value={snapshot.winnerHeadline}
                wide
              />
              <Field
                label="Winner names (comma separated)"
                onChange={(value) =>
                  updateSnapshot({
                    winnerNames: value
                      .split(",")
                      .map((name) => name.trim())
                      .filter(Boolean),
                  })
                }
                value={snapshot.winnerNames.join(", ")}
                wide
              />
              <Field
                label="Team / department"
                onChange={updateField("winnerTeam")}
                value={snapshot.winnerTeam}
              />
              <Field
                label="Card identifier"
                onChange={updateField("cardIdentifier")}
                value={snapshot.cardIdentifier}
              />
            </div>
          </ControlSection>

          <ControlSection
            collapsible
            description="Use this after a round or at the end of the event."
            id="closing-editor"
            title="Between games / closing view"
          >
            <div className={styles.fieldGrid}>
              <Field
                label="Closing headline"
                onChange={updateField("closingHeadline")}
                value={snapshot.closingHeadline}
                wide
              />
              <Field
                label="Closing message"
                multiline
                onChange={updateField("closingMessage")}
                value={snapshot.closingMessage}
                wide
              />
              <Field
                label="Next game"
                onChange={updateField("nextGameType")}
                value={snapshot.nextGameType}
              />
              <Field
                label="Next card"
                onChange={updateField("nextCardColor")}
                value={snapshot.nextCardColor}
              />
              <Field
                label="Next prize"
                onChange={updateField("nextPrize")}
                value={snapshot.nextPrize}
              />
              <Field
                label="Next event date"
                onChange={updateField("nextEventDate")}
                value={snapshot.nextEventDate}
              />
              <Field
                label="Next event venue"
                onChange={updateField("nextEventVenue")}
                value={snapshot.nextEventVenue}
                wide
              />
            </div>
          </ControlSection>
        </div>

        <aside className={styles.controlSidebar}>
          <div className={styles.nowShowing}>
            <span>Now showing</span>
            <strong>{SCREEN_LABELS[snapshot.screen]}</strong>
            <p>
              Round {snapshot.roundNumber} · {snapshot.currentCall} ·{" "}
              {snapshot.calledNumbers.length} calls
            </p>
          </div>
          <nav aria-label="Control page sections" className={styles.quickNav}>
            <h2>Jump to</h2>
            <button onClick={() => openEditor("projector-state")} type="button">
              Projector states
            </button>
            <button onClick={() => openEditor("live-actions")} type="button">
              Live game actions
            </button>
            <button
              onClick={() => openEditor("announcement-editor")}
              type="button"
            >
              Announcement
            </button>
            <button onClick={() => openEditor("event-setup")} type="button">
              Event setup
            </button>
            <button
              onClick={() => openEditor("next-game-editor")}
              type="button"
            >
              Next game
            </button>
            <button
              onClick={() => openEditor("active-game-editor")}
              type="button"
            >
              Active game
            </button>
            <button
              onClick={() => openEditor("interventions-editor")}
              type="button"
            >
              Pause and claims
            </button>
            <button onClick={() => openEditor("winner-editor")} type="button">
              Winner
            </button>
            <button onClick={() => openEditor("closing-editor")} type="button">
              Closing
            </button>
          </nav>
          {snapshot.completedRounds.length > 0 ? (
            <div className={styles.roundHistory}>
              <h2>Completed rounds</h2>
              <div>
                {snapshot.completedRounds
                  .slice()
                  .reverse()
                  .map((round) => (
                    <article key={round.roundNumber}>
                      <span>
                        Round {round.roundNumber} · {round.completedAt}
                      </span>
                      <strong>{round.gameType}</strong>
                      <small>
                        {round.winnerNames.join(", ") || "No winner recorded"} ·{" "}
                        {round.callCount} calls
                      </small>
                    </article>
                  ))}
              </div>
            </div>
          ) : null}
          <div className={styles.safetyCard}>
            <h2>Audience-safe operation</h2>
            <ul>
              <li>Keep this page off the projector.</li>
              <li>Open `/bingo` in the projector window.</li>
              <li>Use the browser fullscreen command on the projector.</li>
              <li>Use Technical Pause before correcting a call.</li>
              <li>Return manually after a rejected claim.</li>
            </ul>
          </div>
          <button
            className={styles.resetEvent}
            onClick={resetEvent}
            type="button"
          >
            <RotateCcw aria-hidden="true" />
            Reset demo event
          </button>
        </aside>
      </div>
    </div>
  );
};
