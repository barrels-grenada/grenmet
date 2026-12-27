import { PreferencesStoreProvider } from "@barrelsgd/theme/components/preferences-provider";
import { ThemeBootScript } from "@barrelsgd/theme/components/theme-boot";
import { PREFERENCE_DEFAULTS } from "@barrelsgd/theme/lib/preferences-config";
import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";
import { scriptNonceFromHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import { headers } from "next/headers";
import { LayoutAccountProvider } from "@/components/account-form";
import { HrShell } from "@/components/hr-shell";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { hrNavigation } from "@/lib/hr-navigation";
import { HR_DEFAULTS } from "@/lib/hr-theme-defaults";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { getSession } from "@/lib/session";

// Per-person pages: never prerendered or cached.
export const dynamic = "force-dynamic";

/** The frame for a page with no shell: signed out, or an organisation that is not the person's. */
function PlainFrame({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <>
      <SkipLink />
      <main
        className="mx-auto w-full max-w-3xl p-6 outline-none"
        id={MAIN_CONTENT_ID}
        tabIndex={-1}
      >
        {children}
      </main>
    </>
  );
}

/**
 * Every organisation page (`/<orgSlug>/...`) draws inside the shared admin
 * shell (ADR-0068). The shell only appears for an organisation in the person's
 * own list; any other slug, an unreadable list or no session gets the plain
 * frame, so the pages' own wording ("No access to this organisation") shows
 * exactly as before and nothing about the organisation leaks into a menu.
 * Pages keep checking the slug and the API keeps checking access: the links
 * the shell hides are cosmetic.
 */
export default async function OrganisationLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ orgSlug: string }>;
}>) {
  const { orgSlug } = await params;
  const session = await getSession();
  const access = session
    ? await resolveOrganisationAccess(session.accessToken, orgSlug)
    : null;
  // The boot script is inline, so it carries this request's CSP nonce
  // (set in src/proxy.ts, #2348).
  const nonce = scriptNonceFromHeaders(await headers());

  let frame: React.ReactNode;
  if (session && access?.state === "granted") {
    const permissions = await loadMyPermissionKeys(session.accessToken);
    frame = (
      <HrShell
        navigation={hrNavigation({
          keys: permissions.ok ? permissions.keys : null,
          orgSlug: access.organisation.slug,
        })}
        organisationName={access.organisation.name}
        orgSlug={access.organisation.slug}
        user={{
          email: session.email,
          id: session.userId,
          name: session.name ?? session.email,
        }}
      >
        <LayoutAccountProvider account={session.userId}>
          {children}
        </LayoutAccountProvider>
      </HrShell>
    );
  } else {
    // Next can keep this frame around a later page of the organisation, with forms.
    const page = session ? (
      <LayoutAccountProvider account={session.userId}>
        {children}
      </LayoutAccountProvider>
    ) : (
      children
    );
    frame = <PlainFrame>{page}</PlainFrame>;
  }

  return (
    <>
      <ThemeBootScript defaults={HR_DEFAULTS} nonce={nonce} />
      <PreferencesStoreProvider
        contentLayout={PREFERENCE_DEFAULTS.content_layout}
        font={PREFERENCE_DEFAULTS.font}
        navbarStyle={HR_DEFAULTS.navbar_style}
        themeMode={HR_DEFAULTS.theme_mode}
        themePreset={PREFERENCE_DEFAULTS.theme_preset}
      >
        {frame}
      </PreferencesStoreProvider>
    </>
  );
}
