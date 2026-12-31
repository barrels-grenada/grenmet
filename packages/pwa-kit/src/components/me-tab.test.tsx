// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OutboxStore, QueuedPunch } from "../lib/punch-outbox";
import { createPunchOutbox } from "../lib/punch-outbox";
import type { MeSource } from "./me-tab";
import { MeTab, useOutboxReplay } from "./me-tab";

const ROSTER_ROW = /Mon 06:00/u;
const SAVED_NOTE = /Saved on this phone/u;

afterEach(cleanup);

function makeOutbox(
  online: boolean,
  send = vi.fn(async () => ({ outcome: "sent" as const }))
) {
  const state = { online };
  let saved: QueuedPunch[] = [];
  const store: OutboxStore = {
    load: () => saved,
    save: (p) => {
      saved = p;
    },
  };
  const outbox = createPunchOutbox({
    ownerId: "user-a",
    store,
    send,
    newKey: () => "punch-key-1",
    isOnline: () => state.online,
  });
  return { outbox, send, state };
}

const roster = [
  { id: "s1", starts: "Mon 06:00", ends: "14:00", place: "Terminal" },
];

describe("MeTab", () => {
  it("shows no payslip screen to a contractor worker, even if a loader is passed", async () => {
    const loadPayslips = vi.fn(async () => [{ id: "p1", period: "November" }]);
    const { outbox } = makeOutbox(true);
    render(
      <MeTab
        outbox={outbox}
        source={{
          workerKind: "contractor",
          loadPayslips,
          loadRoster: async () => roster,
        }}
      />
    );
    await screen.findByText(ROSTER_ROW);
    expect(screen.queryByText("Payslips")).toBeNull();
    expect(loadPayslips).not.toHaveBeenCalled();
  });

  it("shows payslips to an employee", async () => {
    const { outbox } = makeOutbox(true);
    render(
      <MeTab
        outbox={outbox}
        source={{
          workerKind: "employee",
          loadPayslips: async () => [{ id: "p1", period: "November" }],
        }}
      />
    );
    expect(await screen.findByText("November")).toBeInTheDocument();
  });

  it("says Loading in every loaded section, then 'Nothing to show' when each is empty", async () => {
    const { outbox } = makeOutbox(true);
    const never = () => new Promise<never>(() => undefined);
    const view = render(
      <MeTab
        outbox={outbox}
        source={{
          workerKind: "employee",
          loadRoster: never,
          loadLeave: never,
          loadPayslips: never,
          loadNotices: never,
          loadWarnings: never,
        }}
      />
    );
    expect(screen.getAllByText("Loading")).toHaveLength(5);
    view.unmount();
    render(
      <MeTab
        outbox={outbox}
        source={{
          workerKind: "employee",
          loadRoster: async () => [],
          loadLeave: async () => ({ balances: [], requests: [] }),
          loadPayslips: async () => [],
          loadNotices: async () => [],
          loadWarnings: async () => [],
        }}
      />
    );
    await waitFor(() =>
      expect(screen.getAllByText("Nothing to show")).toHaveLength(5)
    );
  });

  it("shows an error alert in each section that fails", async () => {
    const { outbox } = makeOutbox(true);
    const fail = () => Promise.reject(new Error("x"));
    render(
      <MeTab
        outbox={outbox}
        source={{
          workerKind: "employee",
          loadRoster: fail,
          loadLeave: fail,
          loadPayslips: fail,
          loadNotices: fail,
          loadWarnings: fail,
        }}
      />
    );
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(5));
  });

  it("says 'Not available yet' for a section with no loader", () => {
    const { outbox } = makeOutbox(true);
    render(<MeTab outbox={outbox} source={{ workerKind: "employee" }} />);
    expect(screen.getAllByText("Not available yet").length).toBe(5);
  });

  it("shows an error with retry that loads again", async () => {
    const loadNotices = vi
      .fn()
      .mockRejectedValueOnce(new Error("x"))
      .mockResolvedValueOnce([
        { id: "n1", title: "Rota change", body: "Read it" },
      ]);
    const { outbox } = makeOutbox(true);
    const source: MeSource = { workerKind: "contractor", loadNotices };
    render(<MeTab outbox={outbox} source={source} />);
    fireEvent.click(await screen.findByText("Try again"));
    expect(await screen.findByText("Rota change")).toBeInTheDocument();
  });

  it("queues a punch offline and sends it once on the online event", async () => {
    const { outbox, send, state } = makeOutbox(false);
    render(<MeTab outbox={outbox} source={{ workerKind: "contractor" }} />);
    fireEvent.change(screen.getByLabelText("Clock point code"), {
      target: { value: "site-token-01" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Clock in or out" }));
    expect(await screen.findByText(SAVED_NOTE)).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();

    state.online = true;
    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(screen.queryByText(SAVED_NOTE)).toBeNull());
    window.dispatchEvent(new Event("online"));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("hides the clock section when the host turns it off", () => {
    const { outbox } = makeOutbox(true);
    render(
      <MeTab
        clock={false}
        outbox={outbox}
        source={{ workerKind: "contractor" }}
      />
    );
    expect(screen.queryByLabelText("Clock point code")).toBeNull();
  });

  it("leaves Notices out when the host turns them off", () => {
    const { outbox } = makeOutbox(true);
    render(
      <MeTab
        notices={false}
        outbox={outbox}
        source={{ workerKind: "contractor" }}
      />
    );
    expect(screen.queryByText("Notices")).toBeNull();
    expect(screen.getByText("Leave")).toBeInTheDocument();
  });

  it("replays a queued punch after the person leaves the Me tab", async () => {
    const { outbox, send, state } = makeOutbox(false);
    function Host() {
      useOutboxReplay(outbox);
      const [onMe, setOnMe] = useState(true);
      return (
        <>
          <button onClick={() => setOnMe(false)} type="button">
            Today
          </button>
          {onMe ? (
            <MeTab outbox={outbox} source={{ workerKind: "contractor" }} />
          ) : null}
        </>
      );
    }
    render(<Host />);
    fireEvent.change(screen.getByLabelText("Clock point code"), {
      target: { value: "site-token-01" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Clock in or out" }));
    await screen.findByText(SAVED_NOTE);
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(screen.queryByLabelText("Clock point code")).toBeNull();
    state.online = true;
    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });

  it("ignores a slow result from a replaced loader", async () => {
    let resolveSlow: (
      v: { id: string; title: string; body: string }[]
    ) => void = () => undefined;
    const slow = () =>
      new Promise<{ id: string; title: string; body: string }[]>((r) => {
        resolveSlow = r;
      });
    const fast = () =>
      Promise.resolve([{ id: "n2", title: "Fast notice", body: "b" }]);
    const { outbox } = makeOutbox(false);
    const view = render(
      <MeTab
        outbox={outbox}
        source={{ workerKind: "contractor", loadNotices: slow }}
      />
    );
    view.rerender(
      <MeTab
        outbox={outbox}
        source={{ workerKind: "contractor", loadNotices: fast }}
      />
    );
    expect(await screen.findByText("Fast notice")).toBeInTheDocument();
    resolveSlow([{ id: "n1", title: "Slow notice", body: "b" }]);
    await Promise.resolve();
    expect(screen.queryByText("Slow notice")).toBeNull();
  });
});
