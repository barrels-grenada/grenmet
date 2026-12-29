import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { AlertCheckResult } from "@/components/desk/alert-check";
import { describeDeskError } from "@/lib/desk/errors";

const NOT_DONE = /not done/iu;

afterEach(cleanup);

const refused = (code: string, status: number) => ({
  again: () => undefined,
  blocked: "The check did not run. Press Check again",
  error: describeDeskError({
    data: { code, signed_in: "Ben Charles" },
    status,
  }),
  old: false,
  result: null,
});

it.each([
  ["account_changed", "The check was not made: Ben Charles is signed in now."],
  [
    "page_out_of_date",
    "The check was not made: this page is older than the last update of the desk.",
  ],
  [
    "session_locked",
    "The desk was locked, so the check was not made. Unlock it, then retry.",
    401,
  ],
])(
  "never calls the step before it not done (%s)",
  (code, title, status = 412) => {
    render(<AlertCheckResult check={refused(code, status)} />);
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.queryByText(NOT_DONE)).toBeNull();
  }
);
