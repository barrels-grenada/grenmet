import type { Metadata } from "next";
import { AccountPage } from "@/components/account-page";
import { PageAccountField } from "@/components/page-account";
import type { Loaded } from "@/components/rewards-panels";
import {
  AchievementsSection,
  CheckInSection,
  PassportSection,
  StreakSection,
} from "@/components/rewards-panels";
import {
  SettingsRow,
  SettingsSection,
  StatusBadge,
} from "@/components/settings-rows";
import {
  getMyPassport,
  getMyStreak,
  listMyAchievements,
  listMyBadges,
  listMyRewardCards,
} from "@/lib/account-rewards";
import { OTHER_ACCOUNT, OTHER_ACCOUNT_NOTICE } from "@/lib/page-account";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";
import { checkIn, redeemCard } from "./actions";

export const metadata: Metadata = { title: "Rewards — Barrels" };
export const dynamic = "force-dynamic";

const NOTICES: Readonly<Record<string, string>> = {
  failed: "That didn't work. Try again, or ask the team if it keeps happening.",
  [OTHER_ACCOUNT]: OTHER_ACCOUNT_NOTICE,
  "not-ready":
    "That card can't be redeemed right now: you need a full card and no open redemption.",
  redeeming:
    "Your reward is ready. Show the code below to staff to collect it.",
};

const BUTTON =
  "rounded-lg border border-border px-3 py-1.5 font-medium text-foreground text-sm transition hover:bg-muted";

function badgeStatus(badge: { earned: boolean; available: boolean }): string {
  if (badge.earned) return "Earned";
  return badge.available ? "Not yet" : "Unavailable right now";
}

/** A failed section shows a fallback instead of taking the whole tab down. */
async function load<T>(
  area: string,
  run: () => Promise<T>
): Promise<Loaded<T>> {
  try {
    return { data: await run(), ok: true };
  } catch (error) {
    reportError(error, area);
    return { ok: false };
  }
}

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function RewardsPage({ searchParams }: PageProps) {
  const session = await requireSession("/rewards");
  const [cards, badges, passport, achievements, streak] = await Promise.all([
    load("rewards-cards", () => listMyRewardCards(session.accessToken)),
    load("rewards-badges", () => listMyBadges(session.accessToken)),
    load("rewards-passport", () => getMyPassport(session.accessToken)),
    load("rewards-achievements", () => listMyAchievements(session.accessToken)),
    load("rewards-streak", () => getMyStreak(session.accessToken)),
  ]);
  // Fixed codes only: an unknown code shows nothing and is never echoed.
  const noticeParam = (await searchParams).notice;
  const noticeCode = typeof noticeParam === "string" ? noticeParam : "";
  const notice = Object.hasOwn(NOTICES, noticeCode)
    ? NOTICES[noticeCode]
    : undefined;

  return (
    <AccountPage
      current="rewards"
      description="Stamps you earn by going to real events, shops and venues. They have no cash value and can't be transferred."
      title="Rewards"
    >
      {notice ? (
        <p className="text-muted-foreground text-sm" role="status">
          {notice}
        </p>
      ) : null}
      <CheckInSection action={checkIn} notice={noticeCode} />
      <StreakSection streak={streak} />
      <PassportSection trails={passport} />
      <AchievementsSection achievements={achievements} />
      <SettingsSection title="Your cards">
        {cards.ok ? null : (
          <p className="text-muted-foreground py-5 text-sm" role="alert">
            Your cards could not be loaded just now. Refresh the page to try
            again.
          </p>
        )}
        {cards.ok && cards.data.length === 0 ? (
          <p className="text-muted-foreground py-5 text-sm">
            No stamps yet. Cards fill when you are admitted at an event run by a
            business that offers rewards.
          </p>
        ) : null}
        {cards.ok
          ? cards.data.map((card) => (
              <SettingsRow
                action={
                  card.can_redeem ? (
                    <form action={redeemCard}>
                      <PageAccountField />
                      <input
                        name="program_id"
                        type="hidden"
                        value={card.program_id}
                      />
                      <button className={BUTTON} type="submit">
                        Redeem
                      </button>
                    </form>
                  ) : null
                }
                description={`${card.organisation_name} · ${card.balance} of ${card.stamps_required} stamps · ${card.reward_description}`}
                key={card.program_id}
                title={card.program_name}
              >
                <div className="flex flex-wrap gap-2">
                  {card.pending > 0 ? (
                    <StatusBadge tone="neutral">
                      {card.pending} pending
                    </StatusBadge>
                  ) : null}
                  {card.open_redemption_code ? (
                    <StatusBadge tone="on">
                      Show staff code {card.open_redemption_code}
                    </StatusBadge>
                  ) : null}
                </div>
              </SettingsRow>
            ))
          : null}
      </SettingsSection>
      <SettingsSection title="Trust badges">
        {badges.ok ? null : (
          <p className="text-muted-foreground py-5 text-sm" role="alert">
            Trust badges could not be loaded just now. Refresh the page to try
            again.
          </p>
        )}
        {badges.ok
          ? badges.data.map((badge) => (
              <SettingsRow
                description={badge.description}
                key={badge.key}
                title={badge.label}
              >
                <StatusBadge tone={badge.earned ? "on" : "off"}>
                  {badgeStatus(badge)}
                </StatusBadge>
              </SettingsRow>
            ))
          : null}
      </SettingsSection>
    </AccountPage>
  );
}
