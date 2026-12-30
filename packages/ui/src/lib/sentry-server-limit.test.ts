import { describe, expect, it } from "vitest";
import { createServerBeforeSend } from "./sentry-server-limit";

const HOUR = 60 * 60 * 1000;

function fault(lineno: number, value = "private words") {
  return {
    type: undefined,
    exception: {
      values: [
        {
          type: "Error",
          value,
          stacktrace: { frames: [{ filename: "page.js", lineno }] },
        },
      ],
    },
  };
}

describe("createServerBeforeSend", () => {
  it("removes private data from what it sends", () => {
    const sent = createServerBeforeSend()(fault(1));
    expect(sent?.exception.values[0]?.value).toBe("[redacted]");
  });

  it("sends one fault three times an hour, then again in the next hour", () => {
    let time = 0;
    const send = createServerBeforeSend(() => time);
    const sent = [1, 2, 3, 4].map(() => send(fault(1)) !== null);
    expect(sent).toEqual([true, true, true, false]);
    time = HOUR;
    expect(send(fault(1))).not.toBeNull();
  });

  it("still sends a different fault while one repeats", () => {
    const send = createServerBeforeSend(() => 0);
    for (let i = 0; i < 50; i += 1) send(fault(1));
    expect(send(fault(2))).not.toBeNull();
  });

  it("sends at most ten an hour in all", () => {
    const send = createServerBeforeSend(() => 0);
    const sent = Array.from({ length: 30 }, (_, line) => send(fault(line)));
    expect(sent.filter((event) => event !== null)).toHaveLength(10);
  });
});
