import { NextResponse } from "next/server";
import { photoInHeader } from "@/lib/person-in-header";
import { reportError } from "@/lib/report-error";

/**
 * The signed-in person's own photo, for the same top bar as `/who`. An image
 * request names no origin; `same-site` keeps every other website from showing it.
 */
const HEADERS = {
  "Cache-Control": "private, no-store",
  "Content-Disposition": "inline",
  "Cross-Origin-Resource-Policy": "same-site",
  Vary: "Cookie",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(): Promise<Response> {
  try {
    const photo = await photoInHeader();
    if (!photo)
      return new NextResponse(null, { headers: HEADERS, status: 404 });
    for (const [name, value] of Object.entries(HEADERS)) {
      photo.headers.set(name, value);
    }
    return photo;
  } catch (error) {
    reportError(error, "header-photo");
    return new NextResponse(null, { headers: HEADERS, status: 503 });
  }
}
