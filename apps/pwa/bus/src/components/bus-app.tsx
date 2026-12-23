"use client";

import type { RunView } from "@barrelsgd/api-client";
import { InstallHint } from "@barrelsgd/pwa-kit/components/install-hint";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { DriverToday } from "@/components/driver-today";
import { MeTab } from "@/components/me-tab";
import { NextBusTab } from "@/components/next-bus";
import { OfflineShell } from "@/components/offline-shell";
import { RunGone, RunScreen } from "@/components/run-screen";
import { SignInScreen } from "@/components/sign-in-screen";
import { StopPicker } from "@/components/stop-picker";
import { TimesTab } from "@/components/times-tab";
import {
  Body,
  Button,
  CallTransport,
  ErrorLine,
  Middle,
  Title,
} from "@/components/ui";
import { timeNow } from "@/lib/clock";
import { useOnline } from "@/lib/hooks";
import { keep, readKept } from "@/lib/phone-store";
import { nextRun, sameRun } from "@/lib/run-state";
import type { BusSession, Person } from "@/lib/session";
import type { Way } from "@/lib/timetable";
import type { Driver } from "@/lib/use-driver";
import { useDriver, useSentMarks } from "@/lib/use-driver";
import type { Rider } from "@/lib/use-rider";
import { openingWay, useRider } from "@/lib/use-rider";
import type { Gate } from "@/lib/use-session";
import { useSession } from "@/lib/use-session";
import type { Work } from "@/lib/use-work";
import { useWork } from "@/lib/use-work";

/**
 * Bus: a driver's runs and a rider's next bus in one app (docs/design/bus.md).
 * Who sees what follows the account's permissions, never a choice in the app.
 */
export function BusApp({
  navigate = (url: string) => window.location.assign(url),
}: {
  readonly navigate?: (url: string) => void;
}) {
  const { gate, retry, session, signIn, signOut, signingOut } =
    useSession(navigate);
  if (gate.name === "signed-in" && session) {
    return (
      <SignedIn
        key={gate.ownerId}
        onSignOut={(wipe) => void signOut(wipe)}
        ownerId={gate.ownerId}
        person={gate.person}
        session={session}
        signingOut={signingOut}
      />
    );
  }
  return (
    <Frame screen={gate.name}>
      <OfflineShell />
      {gate.name === "sign-in" ? (
        <SignInScreen
          notice={gate.notice}
          onStart={signIn}
          problem={gate.problem}
        />
      ) : (
        <Body>
          <Middle>
            <GateMessage gate={gate} retry={retry} />
          </Middle>
        </Body>
      )}
    </Frame>
  );
}

function GateMessage({
  gate,
  retry,
}: {
  readonly gate: Gate;
  readonly retry: () => void;
}) {
  if (gate.name === "resume-failed") {
    return (
      <>
        <ErrorLine>{gate.message}</ErrorLine>
        <Button look="primary" onPress={retry}>
          Try again
        </Button>
      </>
    );
  }
  if (gate.name === "not-connected") {
    return (
      <p role="status">
        Bus is not connected to its service, so it cannot sign you in yet.
      </p>
    );
  }
  return (
    <p className="text-pwa-muted text-lg" role="status">
      Opening…
    </p>
  );
}

/**
 * The frame of every screen: as high as the phone, only the middle scrolls. A
 * screen that replaces another gives the focus to its title, so a screen reader
 * says where it is.
 */
function Frame({
  children,
  offline,
  screen,
}: {
  readonly children: ReactNode;
  readonly offline?: string | null;
  readonly screen: string;
}) {
  const main = useRef<HTMLElement>(null);
  const shown = useRef(screen);
  useEffect(() => {
    if (shown.current !== screen) {
      shown.current = screen;
      main.current?.querySelector("h1")?.focus();
    }
  }, [screen]);
  return (
    <main
      className="mx-auto flex h-dvh w-full max-w-xl flex-col overflow-hidden pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]"
      ref={main}
    >
      <p className="sr-only" role="status">
        {offline ?? ""}
      </p>
      {offline ? (
        <p
          aria-hidden="true"
          className="bg-pwa-text text-pwa-background shrink-0 px-4 py-2.5 font-semibold"
        >
          {offline}
        </p>
      ) : null}
      {children}
    </main>
  );
}

type Tab = "today" | "next" | "times" | "me";

const TAB_NAMES: Record<Tab, string> = {
  me: "Me",
  next: "Next bus",
  times: "Times",
  today: "Today",
};

const OFFLINE_TEXT: Record<Tab, string | null> = {
  me: null,
  next: "No connection. Saved times.",
  times: "No connection. Saved times.",
  today: "No connection. You can keep working.",
};

function Tabs({
  current,
  onChange,
  tabs,
}: {
  readonly current: Tab;
  readonly onChange: (tab: Tab) => void;
  readonly tabs: readonly Tab[];
}) {
  return (
    <nav
      aria-label="Bus"
      className="border-pwa-rule bg-pwa-background grid shrink-0 auto-cols-fr grid-flow-col border-t-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
    >
      {tabs.map((tab) => (
        <button
          aria-current={tab === current ? "page" : undefined}
          className="text-pwa-muted aria-[current]:text-pwa-accent focus-visible:outline-pwa-accent -mt-0.5 min-h-14 border-t-4 border-transparent px-1 text-lg leading-tight font-semibold focus-visible:outline-3 focus-visible:-outline-offset-4 aria-[current]:border-current"
          key={tab}
          onClick={() => onChange(tab)}
          type="button"
        >
          {TAB_NAMES[tab]}
        </button>
      ))}
    </nav>
  );
}

interface Roles {
  readonly drives: boolean | null;
  readonly rides: boolean | null;
}

/** Which parts this account may use. The last answer is kept for a start without signal. */
function useRoles(ownerId: string) {
  const [roles, setRoles] = useState<Roles>(
    () =>
      readKept("roles", ownerId)?.value ?? {
        drives: null,
        rides: null,
      }
  );
  const drives = useCallback(
    (value: boolean) => setRoles((old) => ({ ...old, drives: value })),
    []
  );
  const rides = useCallback(
    (value: boolean) => setRoles((old) => ({ ...old, rides: value })),
    []
  );
  useEffect(() => {
    if (roles.drives !== null && roles.rides !== null) {
      keep(
        "roles",
        ownerId,
        { drives: roles.drives, rides: roles.rides },
        timeNow().toISOString()
      );
    }
  }, [ownerId, roles]);
  return { drives, rides, roles };
}

function tabsOf({ drives, rides }: Roles): readonly Tab[] {
  return [
    ...(drives ? (["today"] as const) : []),
    ...(rides ? (["next", "times"] as const) : []),
    "me",
  ];
}

const hasNoPart = ({ drives, rides }: Roles) =>
  drives === false && rides === false;

const riderTabOf = (tab: Tab) =>
  tab === "next" || tab === "times" ? tab : null;

/** The tab on screen. A tab whose role was taken away falls back to the first. */
function useTabs(roles: Roles) {
  const [chosen, setTab] = useState<Tab | null>(null);
  const tabs = tabsOf(roles);
  const tab = chosen && tabs.includes(chosen) ? chosen : (tabs[0] ?? "me");
  return { setTab, tab, tabs };
}

const RUN_STEP = "bus-run";

interface RunKey {
  readonly day: string;
  readonly tripId: number;
}

/** An open run is one step in the phone's history, so Back closes it. */
function useOpenRun() {
  const [open, setOpen] = useState<RunKey | null>(null);
  useEffect(() => {
    const onPop = () => setOpen(null);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  return {
    close() {
      setOpen(null);
      if (window.history.state?.step === RUN_STEP) {
        window.history.back();
      }
    },
    open,
    show(run: RunView) {
      window.history.pushState({ step: RUN_STEP }, "");
      setOpen({ day: run.serviceDate, tripId: run.tripId });
    },
  };
}

function SignedIn({
  onSignOut,
  ownerId,
  person,
  session,
  signingOut,
}: {
  readonly onSignOut: (beforeWipe: () => void) => void;
  readonly ownerId: string;
  readonly person: Person | null;
  readonly session: BusSession;
  readonly signingOut: boolean;
}) {
  const online = useOnline();
  const role = useRoles(ownerId);
  const { roles } = role;
  const [chosenWay, setWay] = useState<Way | null>(null);
  const [changingStop, setChangingStop] = useState(false);
  const openRun = useOpenRun();

  const { setTab, tab, tabs } = useTabs(roles);
  const sentMarks = useSentMarks(ownerId);
  const work = useWork(session, ownerId, sentMarks.listener);
  const driver = useDriver({
    active: roles.drives !== false && tab === "today",
    onRole: role.drives,
    ownerId,
    sentMarks,
    session,
    work,
  });
  const rider = useRider({
    active: roles.rides !== false && (tab === "next" || tab === "times"),
    onRole: role.rides,
    ownerId,
    rides: roles.rides === true,
    session,
    work,
  });
  const way = chosenWay ?? openingWay(rider.checkIn, timeNow());
  const officePhone = driver.officePhone ?? rider.officePhone;
  const { run, screen } = openRunOf(driver, openRun.open);

  if (!(roles.drives || roles.rides)) {
    return (
      <WithoutPart
        driver={driver}
        known={hasNoPart(roles)}
        officePhone={officePhone}
        online={online}
        onSignOut={() => onSignOut(() => work.outbox?.clear())}
        rider={rider}
        signingOut={signingOut}
      />
    );
  }

  const hint = (
    <InstallHint
      afterVisits={3}
      appId="bus"
      benefit="Open it in one tap, also without signal."
      title="Put Bus on your home screen"
    />
  );
  const offline = online ? null : OFFLINE_TEXT[tab];

  if (tab === "today" && openRun.open) {
    return (
      <Frame offline={offline} screen={screen}>
        {run ? (
          <RunScreen
            driver={driver}
            key={`${run.tripId}:${run.serviceDate}`}
            onBack={openRun.close}
            run={run}
            work={work}
          />
        ) : (
          <RunGone officePhone={officePhone} onBack={openRun.close} />
        )}
      </Frame>
    );
  }

  const riderTab = riderTabOf(tab);
  const picking = riderTab && (changingStop || rider.stop === null);
  return (
    <Frame offline={offline} screen={picking ? "stop" : tab}>
      <OfflineShell />
      {tab === "today" ? (
        <DriverToday
          driver={driver}
          hint={hint}
          onOpen={openRun.show}
          work={work}
        />
      ) : null}
      {riderTab ? (
        <RiderTab
          hint={hint}
          onPicking={setChangingStop}
          onWay={setWay}
          picking={changingStop}
          rider={rider}
          tab={riderTab}
          way={way}
          work={work}
        />
      ) : null}
      {tab === "me" ? (
        <MeTab
          busToday={nextRun(driver.runs)?.busLabel ?? null}
          busy={signingOut}
          officePhone={officePhone}
          onSignOut={() => onSignOut(() => work.outbox?.clear())}
          person={person}
          session={session}
          work={work}
        />
      ) : null}
      <Tabs
        current={tab}
        onChange={(next) => {
          setTab(next);
          setChangingStop(false);
        }}
        tabs={tabs}
      />
    </Frame>
  );
}

/** The open run in the driver's list, and the name of its screen. */
function openRunOf(driver: Driver, open: RunKey | null) {
  const run =
    open && driver.runs.find((item) => sameRun(item, open.tripId, open.day));
  return { run: run ?? null, screen: `run-${run?.status ?? "gone"}` };
}

/** The rider's part: the next bus or all times, or first which stop is theirs. */
function RiderTab({
  hint,
  onPicking,
  onWay,
  picking,
  rider,
  tab,
  way,
  work,
}: {
  readonly hint: ReactNode;
  readonly onPicking: (picking: boolean) => void;
  readonly onWay: (way: Way) => void;
  readonly picking: boolean;
  readonly rider: Rider;
  readonly tab: "next" | "times";
  readonly way: Way;
  readonly work: Work;
}) {
  if (picking || rider.stop === null) {
    return (
      <StopPicker
        onCancel={rider.stop === null ? undefined : () => onPicking(false)}
        onChoose={(stop) => {
          rider.choose(stop);
          onPicking(false);
        }}
        rider={rider}
      />
    );
  }
  return tab === "times" ? (
    <TimesTab onWay={onWay} rider={rider} way={way} />
  ) : (
    <NextBusTab
      hint={hint}
      onChangeStop={() => onPicking(true)}
      onWay={onWay}
      rider={rider}
      way={way}
      work={work}
    />
  );
}

/** Nobody knows yet what this account may do, or it may do nothing here. */
function WithoutPart({
  driver,
  known,
  officePhone,
  onSignOut,
  online,
  rider,
  signingOut,
}: {
  readonly driver: Driver;
  readonly known: boolean;
  readonly officePhone: string | null;
  readonly onSignOut: () => void;
  readonly online: boolean;
  readonly rider: Rider;
  readonly signingOut: boolean;
}) {
  const problem = driver.problem ?? rider.problem;
  const failed = problem !== null && problem.kind !== "forbidden";
  return (
    <Frame offline={online ? null : "No connection."} screen="no-role">
      <OfflineShell />
      <Body>
        <Middle>
          {known ? (
            <NoRole officePhone={officePhone} />
          ) : (
            <Checking
              failed={failed && !(driver.loading || rider.loading)}
              onRetry={() => {
                driver.reload();
                rider.reload();
              }}
            />
          )}
        </Middle>
      </Body>
      {known ? (
        <div className="shrink-0 px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <Button disabled={signingOut} onPress={onSignOut}>
            {signingOut ? "Signing out…" : "Sign out"}
          </Button>
        </div>
      ) : null}
    </Frame>
  );
}

function NoRole({ officePhone }: { readonly officePhone: string | null }) {
  return (
    <>
      <Title>You are not on the staff bus list yet</Title>
      <p>Ask Transport to add you as a rider or a driver.</p>
      <CallTransport look="primary" phone={officePhone} />
    </>
  );
}

function Checking({
  failed,
  onRetry,
}: {
  readonly failed: boolean;
  readonly onRetry: () => void;
}) {
  return failed ? (
    <>
      <ErrorLine>Your runs and your bus could not be loaded</ErrorLine>
      <p>
        This does not mean there is nothing for you today. Check the signal and
        try again.
      </p>
      <Button look="primary" onPress={onRetry}>
        Try again
      </Button>
    </>
  ) : (
    <p className="text-pwa-muted text-lg" role="status">
      Looking for your runs and your bus…
    </p>
  );
}
