import { env } from "@/env";
import { getNews } from "@/lib/content";
import { shownSections } from "@/lib/sections";

/** The switched sections of this build. Server components only: settings are empty in the browser. */
export const shown = shownSections(env, getNews().length);
