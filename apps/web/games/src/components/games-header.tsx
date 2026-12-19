import { SharedHeader } from "@barrelsgd/ui/components/shared-header";
import { env, signInUrl } from "@/env";

/**
 * The shared Barrels header (ADR-0087) with a Sign in link to the shared front
 * door. This site is static, so it cannot know who is signed in: Bingo is open
 * to play and view, and anything saved or scored will need an account. The
 * link keeps that door visible on every page.
 */
export function GamesHeader({ returnPath = "/" }: { returnPath?: string }) {
  return (
    <SharedHeader
      brand={{ appName: "Games", kind: "app" }}
      className="border-border border-b"
      signInHref={signInUrl(env, returnPath)}
    />
  );
}
