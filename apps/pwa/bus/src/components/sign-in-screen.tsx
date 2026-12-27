import { AskToJoin } from "@barrelsgd/pwa-kit/components/ask-to-join";
import type { ReactNode } from "react";
import { useState } from "react";
import {
  Body,
  Button,
  ErrorLine,
  Foot,
  Middle,
  Panel,
  Title,
} from "@/components/ui";
import { env } from "@/env";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";

/** Sign in with the Barrels account, at auth.barrels.gd. No form here. */
export function SignInScreen({
  children,
  notice,
  onStart,
  problem,
}: {
  /** Who is still signed in on this phone, after a sign-in that failed. */
  readonly children?: ReactNode;
  readonly notice: string | null;
  /** Starts the round trip to auth.barrels.gd (ADR-0086). */
  readonly onStart: () => Promise<void>;
  readonly problem?: Problem | null;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function start() {
    setBusy(true);
    setFailed(false);
    try {
      await onStart();
    } catch {
      // No Web Crypto or storage: say so rather than leave the button dead.
      setFailed(true);
      setBusy(false);
    }
  }

  return (
    <>
      <Body>
        <Middle>
          <Title sub="The staff bus: your runs if you drive, your next bus if you ride.">
            Sign in to Bus
          </Title>
          <p>Use your Barrels account. You come back here when you are done.</p>
          {notice ? (
            <Panel>
              <p role="status">{notice}</p>
            </Panel>
          ) : null}
          {problem || failed ? (
            <ErrorLine>
              {problem
                ? problemMessage(problem)
                : "This phone cannot start the sign-in. Update your browser and try again."}
            </ErrorLine>
          ) : null}
          {problem?.kind === "forbidden" ? (
            <AskToJoin app="bus" authUrl={env.AUTH_URL} />
          ) : null}
          {children}
        </Middle>
      </Body>
      <Foot last>
        <Button disabled={busy} look="primary" onPress={() => void start()}>
          {busy ? "Opening…" : "Sign in with Barrels"}
        </Button>
      </Foot>
    </>
  );
}
