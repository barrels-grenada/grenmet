import { handleAction } from "@/lib/action-route";
import { saveSettings } from "@/lib/requests/settings";
import { saveSettingsSchema } from "@/lib/requests/settings-inputs";

export const dynamic = "force-dynamic";

/** Save the settings; this opens and closes the public forms (`requests.settings.manage`). */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  return handleAction(
    request,
    params,
    saveSettingsSchema,
    "request-settings",
    saveSettings,
    `/${encodeURIComponent(org)}/requests/settings`
  );
}
