import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSentryAfterResponse } from "./flush-sentry";

const { context, flush } = vi.hoisted(() => ({
  context: vi.fn(),
  flush: vi.fn(() => Promise.resolve(true)),
}));

vi.mock("@sentry/nextjs", () => ({ flush }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: context }));

afterEach(() => vi.clearAllMocks());

describe("flushSentryAfterResponse", () => {
  it("keeps the Worker alive until queued events are sent", async () => {
    const waitUntil = vi.fn();
    context.mockReturnValue({ ctx: { waitUntil } });
    flushSentryAfterResponse();
    await vi.waitFor(() => expect(waitUntil).toHaveBeenCalled());
    expect(flush).toHaveBeenCalledWith(2000);
    expect(waitUntil).toHaveBeenCalledWith(flush.mock.results[0]?.value);
  });

  it("does nothing outside a Worker", async () => {
    context.mockImplementation(() => {
      throw new Error("no context");
    });
    flushSentryAfterResponse();
    await vi.waitFor(() => expect(context).toHaveBeenCalled());
    expect(flush).not.toHaveBeenCalled();
  });
});
