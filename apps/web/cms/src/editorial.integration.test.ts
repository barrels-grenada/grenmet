import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deletedAccountsRequestSchema } from "@barrelsgd/api-client";
import { postgresAdapter } from "@payloadcms/db-postgres";
import { sql } from "@payloadcms/db-postgres/drizzle";
import { lexicalEditor } from "@payloadcms/richtext-lexical";
import type { Payload } from "payload";
import {
  buildConfig,
  createLocalReq,
  getPayload,
  handleEndpoints,
} from "payload";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DeskUpdates } from "./collections/desk-updates";
import { Discover } from "./collections/discover";
import { GaaNews } from "./collections/gaa-news";
import { LivePosts } from "./collections/live-posts";
import { Media } from "./collections/media";
import { PublicationLog } from "./collections/publication-log";
import { Questions } from "./collections/questions";
import { ReportNotes } from "./collections/report-notes";
import { SignalBriefs, SignalStories } from "./collections/signal";
import { Stories } from "./collections/stories";
import { Tenants } from "./collections/tenants";
import { Users } from "./collections/users";
import { testDatabaseUrl } from "./env";
import { CardPictures } from "./globals/card-pictures";
import { Homepage } from "./globals/homepage";
import { WeatherNow } from "./globals/weather-now";
import { forgetDeletedAccounts } from "./lib/deleted-accounts";
import { readFastApiIdentity } from "./lib/fastapi-identity";
import { lockingFormState } from "./lib/form-state";
import { findGaaNews } from "./lib/gaa-feed";
import { gaaNewsOpen } from "./lib/gaa-switch";
import { grenadaToday } from "./lib/grenada-day";
import { limitLockedDocuments } from "./lib/locked-documents";
import { findNewsletterItems } from "./lib/newsletter-feed";
import { isPreviewCollection } from "./lib/preview-link";
import {
  findArticles,
  findDiscover,
  findHomepage,
  findLivePosts,
  findQuestions,
  findWeatherNow,
} from "./lib/public-feed";
import { isOnSite, publicWhere } from "./lib/publication-window";
import type { EditorialSlug } from "./lib/reader-fields";
import { feedRead, READER_FIELDS } from "./lib/reader-fields";
import { findSignal } from "./lib/signal-feed";
import { importSignal } from "./lib/signal-import";
import { limitSignedOut } from "./lib/signed-out";
import { fillFilePublications, tenantIds, tenantsPlugin } from "./lib/tenants";
import type { DeskUpdate, User } from "./payload-types";

vi.mock("./lib/gaa-switch", () => ({ gaaNewsOpen: vi.fn() }));
vi.mock("./lib/fastapi-identity", () => ({ readFastApiIdentity: vi.fn() }));

function body(text: string): NonNullable<DeskUpdate["body"]> {
  return {
    root: {
      type: "root",
      version: 1,
      direction: null,
      format: "",
      indent: 0,
      children: [
        {
          type: "paragraph",
          version: 1,
          direction: null,
          format: "",
          indent: 0,
          children: [
            {
              type: "text",
              version: 1,
              text,
              format: 0,
              detail: 0,
              mode: "normal",
              style: "",
            },
          ],
        },
      ],
    },
  };
}

const DESK_SLUG = /^updates\/\d{4}\/\d{2}\/preparing-for-the-season$/u;

// An isolated schema keeps trial content and all other databases untouched.
// Skipped without CMS_TEST_DATABASE_URL (the plain unit run); the ci-web.yml storage job
// runs it through scripts/verification/storage.sh (#4344).
describe.skipIf(!testDatabaseUrl)("CMS editorial workflow in Postgres", () => {
  let payload: Payload;
  let editor: User;
  let author: User;
  const schema = `cms_test_${randomUUID().replaceAll("-", "")}`;
  let config: ReturnType<typeof buildConfig>;
  beforeAll(async () => {
    vi.stubEnv("PAYLOAD_SECRET", "integration-test-only-secret-at-least-32");
    vi.stubEnv(
      "DATABASE_URL",
      testDatabaseUrl ?? "postgresql://localhost/unused"
    );
    vi.stubEnv("CMS_URL", "http://localhost:3006");
    config = buildConfig({
      secret: "integration-test-only-secret-at-least-32-characters",
      editor: lexicalEditor(),
      db: postgresAdapter({
        pool: { connectionString: testDatabaseUrl },
        schemaName: schema,
        push: true,
      }),
      collections: [
        DeskUpdates,
        Stories,
        Questions,
        Discover,
        LivePosts,
        ReportNotes,
        SignalStories,
        SignalBriefs,
        GaaNews,
        Media,
        Tenants,
        Users,
        PublicationLog,
      ],
      plugins: [tenantsPlugin()],
      globals: [WeatherNow, CardPictures, Homepage],
      admin: { user: "users", importMap: { autoGenerate: false } },
      graphQL: { disable: true },
      typescript: { autoGenerate: false },
    })
      .then(limitSignedOut)
      .then(limitLockedDocuments);
    payload = await getPayload({ config });
    editor = await payload.create({
      draft: true,
      collection: "users",
      data: {
        email: "editor@example.test",
        username: "editor",
        fastapiUserId: "fastapi-editor",
        role: "editor",
        permissionKeys: [
          "cms.article.create",
          "cms.article.edit.all",
          "cms.article.manage",
          "cms.publish.desk-updates",
        ],
      },
    });
    author = await payload.create({
      draft: true,
      collection: "users",
      overrideAccess: true,
      data: {
        email: "author@example.test",
        username: "author",
        fastapiUserId: "fastapi-author",
        role: "author",
        permissionKeys: ["cms.article.create"],
      },
    });
  }, 30_000);
  afterAll(async () => {
    if (payload) {
      await payload.db.drizzle.execute(
        sql.raw(`DROP SCHEMA "${schema}" CASCADE`)
      );
      await payload.destroy();
    }
    vi.unstubAllEnvs();
  });
  it("mirrors one FastAPI identity and rejects revoked and cross-origin sessions", async () => {
    const identity = {
      fastapiUserId: "upstream-id",
      username: "original.name",
      email: "upstream@example.test",
      isSuperuser: false,
    };
    const upstream = vi.mocked(readFastApiIdentity).mockResolvedValue(identity);
    const headers = new Headers({
      cookie: "grenmet_session=valid",
      origin: "http://localhost:3006",
    });
    const first = await payload.auth({ headers });
    expect(first.user?.username).toBe("original.name");
    expect(first.user).toMatchObject({ shownName: null });
    upstream.mockResolvedValue({ ...identity, shownName: "Asha Example" });
    const named = await payload.auth({ headers });
    expect(named.user).toMatchObject({
      id: first.user?.id,
      shownName: "Asha Example",
    });
    expect(first.user?.role).toBe("author");
    upstream.mockResolvedValue({ ...identity, username: "renamed.staff" });
    const renamed = await payload.auth({ headers });
    expect(renamed.user?.id).toBe(first.user?.id);
    expect(renamed.user?.username).toBe("renamed.staff");
    upstream.mockResolvedValue({
      ...identity,
      permissionKeys: ["cms.article.manage"],
    });
    expect((await payload.auth({ headers })).user?.role).toBe("editor");
    upstream.mockResolvedValue({
      ...identity,
      permissionKeys: ["cms.article.create"],
    });
    expect((await payload.auth({ headers })).user?.role).toBe("author");
    upstream.mockResolvedValue(null);
    expect((await payload.auth({ headers })).user).toBeNull();
    upstream.mockResolvedValue(identity);
    expect(
      (
        await payload.auth({
          headers: new Headers({
            cookie: "grenmet_session=valid",
            origin: "https://untrusted.test",
          }),
        })
      ).user
    ).toBeNull();
  });
  it("clears its copy of a deleted account and keeps what the person wrote", async () => {
    const leaver = await payload.create({
      draft: true,
      collection: "users",
      data: {
        email: "leaver@example.test",
        username: "leaver",
        fastapiUserId: randomUUID(),
        role: "editor",
        permissionKeys: ["cms.article.create"],
      },
    });
    const written = await payload.create({
      draft: true,
      collection: "desk-updates",
      overrideAccess: false,
      user: { ...leaver, shownName: "Asha Example" },
      data: {
        title: "Rain gauges",
        summary: "How we read them.",
        status: "draft",
        body: body("Every morning"),
      },
    });
    vi.stubEnv(
      "CMS_SSO_CLIENT_SECRET",
      "integration-test-only-client-secret-32"
    );
    vi.stubGlobal("fetch", async (input: Request | string, init?: object) => {
      // As the API: it refuses a request that is not of its form.
      deletedAccountsRequestSchema.parse(await new Request(input, init).json());
      return Response.json({ deleted: [leaver.fastapiUserId] });
    });
    try {
      expect(await forgetDeletedAccounts(payload)).toBe(1);
      // Cleared once: the next look has nothing to do.
      expect(await forgetDeletedAccounts(payload)).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
    const { docs } = await payload.find({
      collection: "users",
      pagination: false,
    });
    expect(JSON.stringify(docs)).not.toContain("leaver");
    expect(docs.find(({ id }) => id === leaver.id)).toMatchObject({
      email: `${leaver.id}@deleted.invalid`,
      fastapiUserId: leaver.fastapiUserId,
      permissionKeys: [],
      role: "author",
      username: "Deleted account",
    });
    expect(docs.find(({ id }) => id === author.id)).toMatchObject({
      email: "author@example.test",
      username: "author",
    });
    expect(
      await payload.findByID({
        collection: "desk-updates",
        draft: true,
        id: written.id,
      })
    ).toMatchObject({
      author: { id: leaver.id, username: "Deleted account" },
      authorName: "Asha Example",
      title: "Rain gauges",
    });
  });
  it("keeps designated editorial roles for mirrored staff", () => {
    expect(editor.role).toBe("editor");
    expect(author.role).toBe("author");
  });
  it("blocks public signup and author role escalation", async () => {
    await expect(
      payload.create({
        collection: "users",
        draft: true,
        overrideAccess: false,
        data: {
          email: "public@example.test",
          username: "public",
          fastapiUserId: "fastapi-public",
          role: "editor",
        },
      })
    ).rejects.toThrow();
    await expect(
      payload.update({
        collection: "users",
        id: author.id,
        overrideAccess: false,
        user: author,
        data: { role: "editor" },
      })
    ).rejects.toThrow();
    for (const data of [
      { fastapiUserId: "forged", username: "forged" },
      { role: "editor" as const },
      { permissionKeys: ["cms.article.manage"], isSuperuser: true },
    ]) {
      await expect(
        payload.update({
          collection: "users",
          id: author.id,
          overrideAccess: false,
          user: editor,
          data,
        })
      ).rejects.toThrow();
    }
  });
  it("keeps rich text private until a permitted editor publishes a reviewed article", async () => {
    const article = await payload.create({
      draft: true,
      collection: "desk-updates",
      overrideAccess: false,
      user: author,
      data: {
        title: "Preparing for the season",
        summary: "Check your supplies before the peak.",
        kind: "tropical-outlook",
        relatedLinks: [
          {
            title: "Read the outlook",
            category: "forecast",
            url: "https://weather.gd/forecasts",
          },
        ],
        body: body("Check supplies"),
        status: "draft",
        author: editor.id,
      },
    });
    expect(article.author).toMatchObject({ id: author.id });
    const publicDrafts = await payload.find({
      collection: "desk-updates",
      overrideAccess: false,
    });
    expect(publicDrafts.totalDocs).toBe(0);
    await expect(
      payload.update({
        collection: "desk-updates",
        id: article.id,
        overrideAccess: false,
        user: editor,
        data: { status: "published" },
      })
    ).rejects.toThrow("review");
    await payload.update({
      collection: "desk-updates",
      id: article.id,
      overrideAccess: false,
      user: author,
      data: { status: "review" },
    });
    await expect(
      payload.update({
        collection: "desk-updates",
        id: article.id,
        overrideAccess: false,
        user: author,
        data: { status: "published" },
      })
    ).rejects.toThrow("permission");
    await payload.update({
      collection: "desk-updates",
      id: article.id,
      overrideAccess: false,
      user: editor,
      data: { status: "published" },
    });
    const visible = await payload.find({
      collection: "desk-updates",
      overrideAccess: false,
    });
    expect(visible.totalDocs).toBe(1);
    const [shown] = await findArticles(payload, "desk-updates");
    expect(shown?.body).toBe("Check supplies");
    expect(visible.docs[0]?.kind).toBe("tropical-outlook");
    expect(visible.docs[0]?.slug).toMatch(DESK_SLUG);
    expect(visible.docs[0]?.relatedLinks?.[0]).toMatchObject({
      title: "Read the outlook",
      category: "forecast",
      url: "https://weather.gd/forecasts",
    });
    const history = await payload.findVersions({
      collection: "desk-updates",
      overrideAccess: false,
      user: editor,
      where: { parent: { equals: article.id } },
    });
    expect(history.docs[0]?.version.relatedLinks?.[0]?.url).toBe(
      "https://weather.gd/forecasts"
    );
    await expect(
      payload.update({
        collection: "desk-updates",
        id: article.id,
        overrideAccess: false,
        user: editor,
        data: {
          relatedLinks: [
            { title: "Unsafe", category: "source", url: "javascript:alert(1)" },
          ],
        },
      })
    ).rejects.toThrow("Paste a full HTTP or HTTPS address");
    await payload.update({
      collection: "desk-updates",
      id: article.id,
      overrideAccess: false,
      user: editor,
      data: { relatedLinks: [] },
    });
    expect(
      (
        await payload.findByID({
          collection: "desk-updates",
          id: article.id,
          overrideAccess: false,
        })
      ).relatedLinks ?? []
    ).toEqual([]);
    expect(visible.docs[0]?.author).toBeUndefined();
    await expect(
      payload.update({
        collection: "desk-updates",
        id: article.id,
        overrideAccess: false,
        user: author,
        data: { body: body("Bypass review") },
      })
    ).rejects.toThrow();
    await expect(
      payload.findVersions({
        collection: "desk-updates",
        overrideAccess: false,
      })
    ).rejects.toThrow();
  });
  it("shows readers a person's name or nothing, and keeps what is saved", async () => {
    const collection = "desk-updates" as const;
    const publish = async (title: string, user: User) => {
      const post = await payload.create({
        draft: true,
        collection,
        overrideAccess: false,
        user,
        data: {
          title,
          summary: "For the test.",
          kind: "tropical-outlook",
          relatedLinks: [
            {
              title: "Forecasts",
              category: "forecast",
              url: "https://weather.gd/forecasts",
            },
          ],
          body: body(title),
          status: "review",
          author: user.id,
        },
      });
      await payload.update({
        collection,
        id: post.id,
        overrideAccess: false,
        user: editor,
        data: { status: "published" },
      });
      return post.id;
    };
    const named = { ...author, shownName: "Asha Example" };
    const namedId = await publish("Written by a named author", named);
    const olderId = await publish("Written before the rule", author);
    // What an older post holds: a username.
    await payload.db.updateOne({
      collection,
      id: olderId,
      data: { authorName: "asha.example" },
    });
    const shown = async () => {
      const posts = await findArticles(payload, collection);
      return [namedId, olderId].map(
        (id) => posts.find((post) => post.id === String(id))?.authorName
      );
    };
    expect(await shown()).toEqual(["Asha Example", null]);

    // Readers cannot fetch the saved text, search it or sort by it.
    const read = await payload.findByID({
      collection,
      id: olderId,
      overrideAccess: false,
    });
    expect(read.authorName).toBeUndefined();
    await expect(
      payload.find({
        collection,
        overrideAccess: false,
        where: { authorName: { like: "asha" } },
      })
    ).rejects.toThrow();
    for (const sort of ["authorName", "authorName.x", "author.email.x"])
      await expect(
        payload.find({ collection, overrideAccess: false, sort })
      ).rejects.toThrow("Sort by one of");

    // Nor through a web request, whatever its address asks for.
    const visit = async (query: string) => {
      // Signed out: an earlier test leaves a signed-in answer behind.
      vi.mocked(readFastApiIdentity).mockResolvedValueOnce(null);
      const response = await handleEndpoints({
        config,
        request: new Request(
          `http://localhost:3006/api/${collection}?${query}`
        ),
      });
      return { status: response.status, text: await response.text() };
    };
    const list = await visit(
      "context[readAuthorNames]=true&readAuthorNames=true"
    );
    expect(list.status).toBe(200);
    expect(list.text).toContain("Written by a named author");
    expect(list.text).not.toContain("authorName");
    expect((await visit("sort=-authorName.x")).status).toBe(400);

    // An edit by someone else changes neither the saved text nor what readers see.
    await payload.update({
      collection,
      id: olderId,
      overrideAccess: false,
      user: { ...editor, shownName: "Kim Example" } as User,
      data: { summary: "Edited for the test." },
    });
    const saved = await payload.findByID({ collection, id: olderId });
    expect(saved.authorName).toBe("asha.example");
    expect(await shown()).toEqual(["Asha Example", null]);
  });
  it("prevents authors from editing each other's updates", async () => {
    const page = await payload.create({
      draft: true,
      collection: "desk-updates",
      overrideAccess: false,
      user: editor,
      data: {
        title: "About GMS",
        summary: "Who we are.",
        status: "draft",
        body: body("About GMS"),
        author: editor.id,
      },
    });
    await expect(
      payload.update({
        collection: "desk-updates",
        id: page.id,
        overrideAccess: false,
        user: author,
        data: { body: body("Changed") },
      })
    ).rejects.toThrow();
  });
  it("keeps each section's publish permission to its own collection", async () => {
    const image = await payload.create({
      collection: "media",
      overrideAccess: true,
      data: { alt: "Haze over Grand Anse", credit: "GMS" },
      file: {
        data: Buffer.from("R0lGODlhAQABAAAAACw=", "base64"),
        mimetype: "image/gif",
        name: "haze.gif",
        size: 14,
      },
    });
    const story = await payload.create({
      draft: true,
      collection: "stories",
      overrideAccess: false,
      user: { ...author, shownName: "Asha Example" } as User,
      data: {
        title: "Why the sky turns hazy",
        summary: "Saharan dust crosses the Atlantic.",
        kind: "explainer",
        image: image.id,
        body: body("Dust"),
        status: "review",
        slug: "pending",
        author: author.id,
      },
    });
    await expect(
      payload.update({
        collection: "stories",
        id: story.id,
        overrideAccess: false,
        user: editor,
        data: { status: "published" },
      })
    ).rejects.toThrow("permission");

    // Once it leads the homepage, it carries its author's name there.
    const place = (status: string, leadOnHomepage: boolean) =>
      payload.db.updateOne({
        collection: "stories",
        id: story.id,
        data: {
          leadOnHomepage,
          publishedAt: "2026-12-01T12:00:00.000Z",
          status,
        },
      });
    await place("published", true);
    const { leadStory } = await findHomepage(payload);
    expect(leadStory).toMatchObject({
      id: story.id,
      authorName: "Asha Example",
    });
    await place("review", false);
  });
  it("holds a scheduled item back, takes an item off once its time passes, and records each change with its editor", async () => {
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    const notice = (title: string) => ({
      title,
      summary: "Scheduled for the test.",
      kind: "service-notice" as const,
      body: body(title),
      author: author.id,
      relatedLinks: [
        {
          title: "Forecasts",
          category: "forecast" as const,
          url: "https://weather.gd/forecasts",
        },
      ],
    });
    const later = await payload.create({
      draft: true,
      collection: "desk-updates",
      overrideAccess: false,
      user: author,
      data: { ...notice("Shows tomorrow"), status: "review" },
    });
    const ended = await payload.create({
      draft: true,
      collection: "desk-updates",
      overrideAccess: false,
      user: author,
      data: { ...notice("Taken off yesterday"), status: "review" },
    });
    const shown = await payload.create({
      draft: true,
      collection: "desk-updates",
      overrideAccess: false,
      user: author,
      data: { ...notice("Shows now"), status: "review" },
    });
    await payload.update({
      collection: "desk-updates",
      id: later.id,
      overrideAccess: false,
      user: editor,
      data: { status: "published", publishAt: tomorrow },
    });
    await payload.update({
      collection: "desk-updates",
      id: ended.id,
      overrideAccess: false,
      user: editor,
      data: { status: "published", unpublishAt: yesterday },
    });
    await payload.update({
      collection: "desk-updates",
      id: shown.id,
      overrideAccess: false,
      user: editor,
      data: { status: "published" },
    });
    // What the public feed reads: only the item that is on the site now.
    const onSite = await payload.find({
      collection: "desk-updates",
      ...feedRead(),
      where: publicWhere("desk-updates", new Date(), {
        title: { in: ["Shows tomorrow", "Taken off yesterday", "Shows now"] },
      }),
    });
    expect(onSite.docs.map((doc) => doc.title)).toEqual(["Shows now"]);
    // Taking the scheduled item down is a change in its own right.
    await payload.update({
      collection: "desk-updates",
      id: later.id,
      overrideAccess: false,
      user: editor,
      data: { status: "draft" },
    });
    const log = await payload.find({
      collection: "publication-log",
      overrideAccess: false,
      user: editor,
      depth: 0,
      sort: "createdAt",
      limit: 50,
      where: {
        documentId: {
          in: [later.id, ended.id, shown.id].map((id) => String(id)),
        },
      },
    });
    const rows = log.docs.map((row) => [row.title, row.action, row.actor]);
    expect(rows).toEqual([
      ["Shows tomorrow", "scheduled-publish", editor.id],
      ["Taken off yesterday", "published", editor.id],
      ["Shows now", "published", editor.id],
      ["Shows tomorrow", "unpublished", editor.id],
    ]);
  });

  it("stops pinning a post in the feeds once its pin ends", async () => {
    const homepageEditor = {
      ...editor,
      permissionKeys: [
        ...(editor.permissionKeys as string[]),
        "cms.homepage.manage",
      ],
    };
    const pin = async (title: string, pinUntil: string | null) => {
      const post = await payload.create({
        draft: true,
        collection: "desk-updates",
        overrideAccess: false,
        user: author,
        data: {
          title,
          summary: "Pinned for the test.",
          kind: "service-notice",
          body: body(title),
          author: author.id,
          status: "review",
          relatedLinks: [
            {
              title: "Forecasts",
              category: "forecast",
              url: "https://weather.gd/forecasts",
            },
          ],
        },
      });
      await payload.update({
        collection: "desk-updates",
        id: post.id,
        overrideAccess: false,
        user: homepageEditor,
        data: { status: "published", pinned: true, pinUntil },
      });
      return post.id;
    };
    const day = 86_400_000;
    await pin("Pin ends tomorrow", new Date(Date.now() + day).toISOString());
    await pin("Pin with no end", null);
    const ended = await pin(
      "Pin ended yesterday",
      new Date(Date.now() - day).toISOString()
    );
    const lead = await findArticles(payload, "desk-updates", {
      pinnedOnly: true,
      limit: 20,
    });
    expect(lead.map((article) => article.title).sort()).toEqual([
      "Pin ends tomorrow",
      "Pin with no end",
    ]);
    const all = await findArticles(payload, "desk-updates", { limit: 100 });
    expect(
      all.find((article) => article.title === "Pin ended yesterday")?.pinned
    ).toBe(false);
    const raw = await payload.findByID({
      collection: "desk-updates",
      id: ended,
      overrideAccess: false,
    });
    expect(raw.pinUntil).toBeUndefined();
  });

  const signIn = (user: User | undefined) =>
    user
      ? { "x-test-user": String(user.fastapiUserId) }
      : ({} as Record<string, string>);

  const rest = (
    method: string,
    path: string,
    user?: User,
    body?: FormData | object
  ) =>
    handleEndpoints({
      config,
      request: new Request(`http://localhost:3006/api${path}`, {
        method,
        headers: {
          ...signIn(user),
          ...(body && !(body instanceof FormData)
            ? { "content-type": "application/json" }
            : {}),
        },
        body:
          body === undefined || body instanceof FormData
            ? body
            : JSON.stringify(body),
      }),
    });

  /** From here on the header above decides who is signed in. */
  const signInByHeader = () =>
    vi.mocked(readFastApiIdentity).mockImplementation(async (headers) => {
      const found = await payload.find({
        collection: "users",
        overrideAccess: true,
        where: {
          fastapiUserId: { equals: headers.get("x-test-user") ?? "" },
        },
      });
      const user = found.docs[0];
      return user
        ? {
            fastapiUserId: String(user.fastapiUserId),
            username: user.username,
            email: user.email,
            isSuperuser: false,
            permissionKeys: user.permissionKeys as string[],
          }
        : null;
    });

  describe("media and settings through the REST route", () => {
    let writer: User;
    let other: User;
    const gif = Buffer.from("R0lGODlhAQABAAAAACw=", "base64");

    async function upload(user: User, data: object = {}) {
      const form = new FormData();
      form.set("_payload", JSON.stringify({ alt: "Invented", ...data }));
      form.set(
        "file",
        new File([gif], `invented-${randomUUID()}.gif`, { type: "image/gif" })
      );
      const response = await rest("POST", "/media", user, form);
      expect(response.status).toBe(201);
      return (await response.json()).doc as {
        id: number;
        filename: string;
        uploadedBy?: unknown;
      };
    }

    const rename = async (id: number, user?: User) =>
      (await rest("PATCH", `/media/${id}`, user, { alt: "Changed" })).status;

    const staff = (name: string) =>
      payload.create({
        draft: true,
        collection: "users",
        overrideAccess: true,
        data: {
          email: `${name}@example.test`,
          username: name,
          fastapiUserId: `fastapi-${name}`,
          role: "author",
          permissionKeys: ["cms.article.create"],
        },
      });

    beforeAll(async () => {
      writer = await staff("writer");
      other = await staff("other-writer");
      signInByHeader();
    });

    it("lets a writer change their own unused file and nobody else's", async () => {
      const file = await upload(writer, { uploadedBy: editor.id });
      const stored = await payload.findByID({
        collection: "media",
        id: file.id,
        depth: 0,
      });
      // The server records the uploader, whatever the request says.
      expect(stored.uploadedBy).toBe(writer.id);
      expect(await rename(file.id, writer)).toBe(200);
      expect(await rename(file.id, other)).toBe(403);
      expect(await rename(file.id, undefined)).toBe(401);
      expect(await rename(file.id, editor)).toBe(200);
      await rest("PATCH", `/media/${file.id}`, writer, {
        uploadedBy: other.id,
      });
      expect(await rename(file.id, other)).toBe(403);
      const bulk = await rest(
        "PATCH",
        `/media?where[id][equals]=${file.id}`,
        writer,
        { alt: "Changed" }
      );
      expect(bulk.status).toBe(403);
    });

    it("lets staff renew their session and sign out in the admin", async () => {
      const renewed = await rest("POST", "/users/refresh-token", writer);
      expect(renewed.status).toBe(200);
      expect((await renewed.json()).user.id).toBe(writer.id);
      const left = await rest("POST", "/users/logout", writer);
      expect(left.status).toBe(200);
      expect(left.headers.get("set-cookie")).toContain("Expires=");
      // Without a session there is nothing to renew or to end.
      for (const path of ["/users/refresh-token", "/users/logout"])
        expect((await rest("POST", path)).status).toBe(401);
    });

    it("keeps a file with no recorded uploader for managers", async () => {
      const file = await payload.create({
        collection: "media",
        data: { alt: "From before" },
        file: {
          data: gif,
          mimetype: "image/gif",
          name: "before.gif",
          size: gif.length,
        },
      });
      expect(await rename(file.id, writer)).toBe(403);
      expect(await rename(file.id, editor)).toBe(200);
    });

    it("leaves a draft's file with its writer, and not once it is published", async () => {
      const file = await upload(writer);
      const post = await payload.create({
        draft: true,
        collection: "desk-updates",
        overrideAccess: false,
        user: writer,
        data: {
          title: "Invented post with a picture",
          summary: "Invented.",
          kind: "tropical-outlook",
          body: body("Invented"),
          image: file.id,
          status: "draft",
          author: writer.id,
        },
      });
      expect(await rename(file.id, writer)).toBe(200);
      await payload.update({
        collection: "desk-updates",
        id: post.id,
        overrideAccess: false,
        user: writer,
        data: { status: "review" },
      });
      await payload.update({
        collection: "desk-updates",
        id: post.id,
        overrideAccess: false,
        user: editor,
        data: { status: "published" },
      });
      expect(await rename(file.id, writer)).toBe(403);
      expect(await rename(file.id, editor)).toBe(200);
    });

    it("counts a card picture as in use, and records who saved the settings", async () => {
      const file = await upload(writer);
      const manager = await payload.update({
        collection: "users",
        id: editor.id,
        overrideAccess: true,
        data: {
          permissionKeys: [
            ...(editor.permissionKeys as string[]),
            "cms.homepage.manage",
          ],
        },
      });
      expect(
        (
          await rest("POST", "/globals/card-pictures", manager, {
            week: { image: file.id, credit: "Photo: invented" },
          })
        ).status
      ).toBe(200);
      expect(await rename(file.id, writer)).toBe(403);
      expect(
        (
          await rest("POST", "/globals/homepage", manager, {
            hiddenSections: ["stories"],
          })
        ).status
      ).toBe(200);
      const log = await payload.find({
        collection: "publication-log",
        overrideAccess: true,
        depth: 0,
        sort: "createdAt",
        where: { collection: { in: ["card-pictures", "homepage"] } },
      });
      expect(log.docs.map((row) => [row.title, row.actor])).toEqual([
        ["Card pictures", editor.id],
        ["Hide homepage sections", editor.id],
      ]);
    });

    it("keeps files public and the list for signed-in staff", async () => {
      const file = await upload(writer);
      expect((await rest("GET", "/media")).status).toBe(403);
      expect((await rest("GET", "/media/count")).status).toBe(403);
      expect((await rest("GET", "/media", writer)).status).toBe(200);
      const one = await rest("GET", `/media/${file.id}`);
      expect(one.status).toBe(200);
      expect((await one.json()).uploadedBy).toBeUndefined();
      expect((await rest("GET", `/media/file/${file.filename}`)).status).toBe(
        200
      );
      // The public feeds read through the local API and still get pictures.
      const local = await payload.find({
        collection: "media",
        overrideAccess: false,
        where: { id: { equals: file.id } },
      });
      expect(local.totalDocs).toBe(1);
    });
  });

  describe("when a post is public", () => {
    const SLUGS = Object.keys(READER_FIELDS) as EditorialSlug[];
    const STATES = ["live", "early", "ended", "down"] as const;
    type State = (typeof STATES)[number];
    const HIDDEN = STATES.filter((state) => state !== "live");
    const NONE = 999_999;
    const STAFF_TEXT = "for staff only";
    const DAY = 86_400_000;
    const day = (offset: number) =>
      new Date(Date.now() + offset * DAY).toISOString();
    const ids = {} as Record<EditorialSlug, Record<State, number>>;

    const titleOf = (slug: EditorialSlug) =>
      slug === "questions" ? "question" : "title";
    const name = (slug: EditorialSlug, state: string) =>
      `Window ${state} ${slug}`;

    const read = async (path: string, user?: User) => {
      const response = await rest("GET", path, user);
      const text = await response.text();
      return { status: response.status, text, json: JSON.parse(text) };
    };

    /** Saves a post, then sets what an editor's dates and status leave in the database. */
    async function place(slug: EditorialSlug, data: object, set: object) {
      const post = await payload.create({
        collection: slug,
        user: editor,
        data: { status: "review", ...data } as never,
      });
      await payload.db.updateOne({
        collection: slug,
        id: post.id,
        data: { publishedAt: day(-1), status: "published", ...set },
      });
      return Number(post.id);
    }

    const WINDOW: Record<State, object> = {
      live: { publishAt: day(-1), unpublishAt: day(1) },
      early: { publishAt: day(1) },
      ended: { publishAt: day(-2), unpublishAt: day(-1) },
      down: { status: "draft" },
    };

    beforeAll(async () => {
      signInByHeader();
      const picture = await payload.create({
        collection: "media",
        data: { alt: "Invented picture" },
        file: {
          data: Buffer.from("R0lGODlhAQABAAAAACw=", "base64"),
          mimetype: "image/gif",
          name: "window.gif",
          size: 14,
        },
      });
      const social = { caption: STAFF_TEXT, xText: STAFF_TEXT };
      const content: Record<EditorialSlug, object> = {
        "desk-updates": {
          summary: "Invented.",
          kind: "forecasts",
          includeInNewsletter: true,
          social,
        },
        stories: {
          summary: "Invented.",
          kind: "world",
          image: picture.id,
          body: body("Story text"),
          seo: { description: STAFF_TEXT },
          social: { ...social, image: picture.id },
        },
        "report-notes": {
          summary: "Invented.",
          body: body("Report text"),
          relatedLinks: [
            {
              title: "Invented product",
              category: "forecast",
              url: "https://weather.barrels.gd/weather/issued/00000000-0000-4000-8000-000000000001",
              isMain: true,
            },
          ],
          social,
        },
        questions: { shortAnswer: "Invented.", body: body("Answer text") },
        discover: { type: "fact", fact: "Invented.", source: "Invented" },
        "live-posts": { kind: "update", text: "Invented." },
      };
      for (const slug of SLUGS) {
        ids[slug] = {} as Record<State, number>;
        for (const state of STATES)
          ids[slug][state] = await place(
            slug,
            { ...content[slug], [titleOf(slug)]: name(slug, state) },
            WINDOW[state]
          );
      }
    }, 60_000);

    it.each(SLUGS)(
      "lists and counts the live post alone in %s",
      async (slug) => {
        const title = titleOf(slug);
        const all = `where[${title}][like]=Window&limit=100&depth=2`;
        const list = await read(`/${slug}?${all}`);
        expect(list.json.docs.map((doc: never) => doc[title])).toEqual([
          name(slug, "live"),
        ]);
        expect(list.json.totalDocs).toBe(1);
        expect((await read(`/${slug}/count?${all}`)).json.totalDocs).toBe(1);
        expect((await read(`/${slug}/${ids[slug].live}`)).status).toBe(200);
        expect((await read(`/${slug}?${all}`, editor)).json.totalDocs).toBe(4);
      }
    );

    it("agrees with the stored-story query at the exact publication boundaries", async () => {
      const story = await payload.findByID({
        collection: "stories",
        id: ids.stories.live,
        depth: 0,
      });
      if (!(story.publishAt && story.unpublishAt)) {
        throw new Error("The fixture story needs a start and an end.");
      }
      const from = Date.parse(story.publishAt);
      const until = Date.parse(story.unpublishAt);
      const checks = [
        [from - 1, false],
        [from, true],
        [until - 1, true],
        [until, false],
      ] as const;

      for (const [at, visible] of checks) {
        const now = new Date(at);
        const result = await payload.find({
          collection: "stories",
          // Evaluate this predicate alone at the fixed time.
          overrideAccess: true,
          depth: 0,
          limit: 1,
          where: publicWhere("stories", now, { id: { equals: story.id } }),
        });

        expect(isOnSite(story, now)).toBe(visible);
        expect(result.docs.map(({ id }) => id)).toEqual(
          visible ? [story.id] : []
        );
      }
    });

    /** One signed-out answer in full, but for the address it was asked at. */
    async function answer(
      [method, before, after]: readonly [string, string, string],
      slug: string,
      id: number
    ) {
      const path = `/${slug}${before}${id}${after}`;
      const response = await rest(
        method,
        path,
        undefined,
        method === "GET" || method === "DELETE" ? undefined : {}
      );
      return {
        request: method + before + after,
        status: response.status,
        text: (await response.text()).replaceAll(path, ""),
      };
    }
    const REQUESTS = [
      ["GET", "/", ""],
      ["GET", "/", "?depth=0"],
      ["GET", "/?where[id][equals]=", ""],
      ["GET", "/count?where[id][equals]=", ""],
      ["GET", "/versions?where[parent][equals]=", ""],
      ["PATCH", "/", ""],
      ["DELETE", "/", ""],
      ["POST", "/", "/duplicate"],
      ["POST", "/access/", ""],
    ] as const;

    it.each(HIDDEN)(
      "answers for the %s post as for no post at all",
      async (state) => {
        for (const slug of SLUGS) {
          const id = ids[slug][state];
          for (const request of REQUESTS)
            expect(await answer(request, slug, id)).toEqual(
              await answer(request, slug, NONE)
            );
          const saved = await payload.findVersions({
            collection: slug,
            limit: 1,
            where: { parent: { equals: id } },
          });
          const version = Number(saved.docs[0]?.id);
          expect(version).toBeGreaterThan(0);
          for (const method of ["GET", "POST"]) {
            const request = [method, "/versions/", ""] as const;
            expect(await answer(request, slug, version)).toEqual(
              await answer(request, slug, NONE)
            );
          }
          const query = `where[${titleOf(slug)}][equals]=${name(slug, state)}`;
          expect((await read(`/${slug}?${query}`)).json.docs).toEqual([]);
          expect((await read(`/${slug}/count?${query}`)).json.totalDocs).toBe(
            0
          );

          // Staff keep opening it, with every field, and the admin's lookup answers them.
          const opened = await read(`/${slug}/${id}`, editor);
          expect(opened.json).toMatchObject({
            [titleOf(slug)]: name(slug, state),
            author: { id: editor.id },
          });
          const mine = await rest("POST", `/${slug}/access/${id}`, editor, {});
          expect(mine.status).toBe(200);
          expect(await mine.json()).toMatchObject({ read: true, update: true });
        }
      }
    );

    it("answers for a record of the desk's work as for none", async () => {
      const log = await payload.create({
        collection: "publication-log",
        data: {
          action: "published",
          collection: "stories",
          documentId: String(ids.stories.early),
          title: name("stories", "early"),
        },
      });
      const lock = await payload.create({
        collection: "payload-locked-documents",
        data: {
          document: { relationTo: "stories", value: ids.stories.early },
          user: { relationTo: "users", value: editor.id },
        },
      });
      for (const [slug, id] of [
        ["publication-log", Number(log.id)],
        ["payload-locked-documents", Number(lock.id)],
        ["users", editor.id],
      ] as const)
        for (const request of REQUESTS)
          expect([slug, await answer(request, slug, id)]).toEqual([
            slug,
            await answer(request, slug, NONE),
          ]);
      await payload.delete({
        collection: "payload-locked-documents",
        id: lock.id,
      });
    });

    it("ends a live post at its expiry and a sky note with its days", async () => {
      const gone = [
        await place(
          "live-posts",
          { title: "Expired post", kind: "update", text: "Invented." },
          { expiresAt: day(-1) }
        ),
        await place(
          "live-posts",
          { title: "Note without an end", kind: "note", text: "Invented." },
          { expiresAt: null }
        ),
      ];
      const sky = (from: number, to: number, time = "T12:00:00.000Z") => {
        // Days in Grenada, saved with whatever time of day the editor's browser sends.
        const on = (offset: number) =>
          `${grenadaToday(new Date(Date.now() + offset * DAY)).iso}${time}`;
        return place(
          "discover",
          {
            title: `Sky note ${from}`,
            type: "sky-note",
            note: "Invented.",
            startsOn: on(from),
            endsOn: on(to),
          },
          {}
        );
      };
      for (const id of gone)
        expect((await read(`/live-posts/${id}`)).status).toBe(404);
      for (const id of [
        await sky(1, 5, "T00:00:00.000Z"),
        await sky(-5, -1, "T23:59:59.000Z"),
      ])
        expect((await read(`/discover/${id}`)).status).toBe(404);
      expect((await findDiscover(payload)).skyNote).toBeNull();

      const note = await place(
        "live-posts",
        { title: "Note", kind: "note", text: "Showers ease." },
        { expiresAt: day(1) }
      );
      expect((await read(`/live-posts/${note}`)).status).toBe(200);
      expect((await findWeatherNow(payload)).note?.text).toBe("Showers ease.");
      // Its first day is its last day too.
      for (const time of ["T00:00:00.000Z", "T23:59:59.000Z"]) {
        const today = await sky(0, 0, time);
        expect((await read(`/discover/${today}`)).status).toBe(200);
        expect((await findDiscover(payload)).skyNote?.title).toBe("Sky note 0");
        await payload.delete({ collection: "discover", id: today });
      }
    });

    it.each(SLUGS)(
      "gives and filters %s by the listed fields only",
      async (slug) => {
        const allowed = ["id", "updatedAt", ...READER_FIELDS[slug]];
        const { json, text } = await read(`/${slug}/${ids[slug].live}?depth=2`);
        expect(
          Object.keys(json).filter((key) => !allowed.includes(key))
        ).toEqual([]);
        expect(json).toHaveProperty(titleOf(slug), name(slug, "live"));
        expect(text).not.toContain(STAFF_TEXT);
        for (const key of ["author", "createdAt", "status", "unpublishAt"])
          expect(json).not.toHaveProperty(key);

        const { flattenedFields } = payload.collections[slug].config;
        const staffPaths = flattenedFields.flatMap((field) => {
          if (allowed.includes(field.name)) return [];
          if (field.type === "group")
            return field.flattenedFields.map(
              (item) => `${field.name}.${item.name}`
            );
          return "relationTo" in field && Array.isArray(field.relationTo)
            ? [`${field.name}.value`]
            : [field.name];
        });
        expect(staffPaths).toContain("publishAt");
        for (const path of staffPaths) {
          // Payload cannot ask whether a link to one of several collections exists.
          const test = path.endsWith(".value") ? "[equals]=1" : "[exists]=true";
          const query = `/${slug}?where[${path}]${test}`;
          expect([path, (await read(query)).status]).toEqual([path, 400]);
          expect([path, (await read(query, editor)).status]).toEqual([
            path,
            200,
          ]);
          expect((await read(`/${slug}?sort=${path}`)).status).toBe(400);
        }
      }
    );

    it("keeps a hidden post out of the posts that link to it", async () => {
      const { early, live } = ids.stories;
      const linked = (id: number) => ({
        relationTo: "stories" as const,
        value: id,
      });
      const today = new Date();
      const text = body("Linked text");
      text.root.children.push({
        type: "relationship",
        version: 1,
        format: "",
        ...linked(early),
      } as never);
      const posts = {
        questions: await place(
          "questions",
          {
            question: "Which stories follow?",
            shortAnswer: "Invented.",
            body: text,
            related: [linked(early), linked(live)],
          },
          {}
        ),
        discover: await place(
          "discover",
          {
            title: "On this day",
            type: "on-this-day",
            day: today.getUTCDate(),
            month: String(today.getUTCMonth() + 1),
            year: 2004,
            whatHappened: "Invented.",
            story: early,
          },
          {}
        ),
      };
      const hidden = name("stories", "early");
      for (const [slug, id] of Object.entries(posts)) {
        for (const depth of [0, 1, 3]) {
          const answer = await read(`/${slug}/${id}?depth=${depth}`);
          expect(answer.status).toBe(200);
          expect(answer.text).not.toContain(hidden);
          expect(answer.text).not.toContain('"stories"');
        }
        expect((await read(`/${slug}/${id}?depth=1`, editor)).text).toContain(
          hidden
        );
      }
      for (const query of [
        "discover?where[story.title][like]=Window",
        `discover?where[story][equals]=${early}`,
        `questions?where[related.value][equals]=${early}`,
        "questions?where[body][exists]=true",
      ])
        expect([query, (await read(`/${query}`)).status]).toEqual([query, 400]);

      const [question] = await findQuestions(payload, {
        slug: "questions/which-stories-follow",
      });
      expect(question?.related.map((item) => item.title)).toEqual([
        name("stories", "live"),
      ]);
      const story = async () =>
        (await findDiscover(payload)).onThisDay?.story ?? null;
      expect(await story()).toBeNull();
      await payload.db.updateOne({
        collection: "discover",
        id: posts.discover,
        data: { story: live },
      });
      expect((await story())?.title).toBe(name("stories", "live"));
    });

    it("leaves the public feeds everything they shape", async () => {
      const articles = await Promise.all(
        (["desk-updates", "stories", "report-notes"] as const).map(
          async (slug) =>
            (await findArticles(payload, slug, { limit: 100 })).filter(
              ({ title }) => title.startsWith("Window")
            )
        )
      );
      expect(articles.flat().map(({ title }) => title)).toEqual([
        name("desk-updates", "live"),
        name("stories", "live"),
        name("report-notes", "live"),
      ]);
      expect(articles[1]?.[0]).toMatchObject({
        body: "Story text",
        socialImageUrl: expect.stringContaining("window"),
      });
      expect(JSON.stringify(articles)).not.toContain(STAFF_TEXT);

      const flag = (state: State, featuredOrder: number) =>
        payload.db.updateOne({
          collection: "questions",
          id: ids.questions[state],
          data: { featured: true, featuredOrder },
        });
      await flag("early", 1);
      await flag("live", 2);
      const { featuredQuestions } = await findHomepage(payload);
      expect(featuredQuestions.map((item) => item.question)).toEqual([
        name("questions", "live"),
      ]);
      const updates = await findLivePosts(payload, { kind: "update" });
      expect(updates.map(({ title }) => title)).toEqual([
        name("live-posts", "live"),
      ]);
      const digest = await findNewsletterItems(payload, {
        origin: "https://weather.example.test",
      });
      expect(digest.map(({ title }) => title)).toEqual([
        name("desk-updates", "live"),
      ]);
    });

    it("still previews a post that is not public yet", async () => {
      vi.stubEnv("GMS_PREVIEW_URL", "https://weather.example.test/preview");
      vi.doMock("./payload.config", () => ({ default: config }));
      const { GET } = await import("./app/api/public/preview/route");
      for (const { admin, slug } of [Stories, ReportNotes]) {
        const link = await admin?.preview?.(
          { id: ids[slug as EditorialSlug].early },
          { req: { user: editor } } as never
        );
        const token = new URL(String(link)).searchParams.get("token");
        const response = await GET(
          new Request(`http://localhost:3006/api/public/preview?token=${token}`)
        );
        expect(response.status).toBe(200);
        expect((await response.json()).preview.item).toMatchObject({
          title: name(slug as EditorialSlug, "early"),
          body: expect.stringContaining("text"),
        });
      }
    });
  });
  it("shows a signed-in account without weather keys no more than a reader", async () => {
    // As another organisation's writer would be, once the CMS holds its content.
    const outsider = await payload.create({
      draft: true,
      collection: "users",
      data: {
        email: "outsider@example.test",
        username: "outsider",
        fastapiUserId: "fastapi-outsider",
        role: "author",
        permissionKeys: ["cms.signal.write"],
      },
    });
    const as = { overrideAccess: false as const, user: outsider };
    // Their own draft, from when they had a weather key: authorship opens nothing.
    const draft = await payload.create({
      draft: true,
      collection: "desk-updates",
      user: { ...outsider, permissionKeys: ["cms.article.create"] },
      data: {
        title: "Not yet for readers",
        summary: "A draft of the weather office.",
        status: "draft",
        body: body("Only the office reads this"),
      },
    });
    const picture = await payload.create({
      collection: "media",
      data: { alt: "Not yet used" },
      file: {
        data: Buffer.from("a,b\n1,2\n"),
        mimetype: "text/csv",
        name: "unused.csv",
        size: 8,
      },
    });
    const found = await payload.find({
      collection: "desk-updates",
      ...as,
      where: { id: { equals: draft.id } },
    });
    expect(found.totalDocs).toBe(0);
    await expect(
      payload.findVersions({ collection: "desk-updates", ...as })
    ).rejects.toThrow();
    await expect(
      payload.update({
        collection: "desk-updates",
        id: draft.id,
        data: { title: "Taken over" },
        ...as,
      })
    ).rejects.toThrow();
    await expect(
      payload.findGlobal({ slug: "card-pictures", ...as })
    ).rejects.toThrow();
    await expect(
      payload.findGlobalVersions({ slug: "homepage", ...as })
    ).rejects.toThrow();
    await expect(
      payload.find({ collection: "publication-log", ...as })
    ).rejects.toThrow();
    // The admin reads through the local API, so that is no way round either.
    // Their own publication's files only, and this one's are all the weather service's.
    expect((await payload.find({ collection: "media", ...as })).totalDocs).toBe(
      0
    );
    await expect(
      payload.findGlobalVersions({ slug: "weather-now", ...as })
    ).rejects.toThrow();
    await payload.create({
      collection: "payload-locked-documents",
      data: {
        document: { relationTo: "desk-updates", value: draft.id },
        user: { relationTo: "users", value: editor.id },
      },
    });
    // Empty, not refused: Payload's own pages read this list for everyone.
    const locks = await payload.find({
      collection: "payload-locked-documents",
      ...as,
    });
    expect(locks.totalDocs).toBe(0);
    const preview = payload.collections["desk-updates"].config.admin.preview;
    vi.stubEnv("GMS_PREVIEW_URL", "https://preview.example.test");
    const link = (user: User) =>
      preview?.(draft as unknown as Record<string, unknown>, {
        locale: "",
        req: { user } as never,
        token: null,
      });
    expect(await link(outsider)).toBeNull();
    expect(await link(editor)).toContain("https://preview.example.test");
    const listed = await handleEndpoints({
      config,
      request: new Request("http://localhost:3006/api/media"),
    });
    expect(listed.status).toBe(403);
    vi.mocked(readFastApiIdentity).mockResolvedValue({
      email: outsider.email,
      fastapiUserId: outsider.fastapiUserId,
      isSuperuser: false,
      permissionKeys: ["cms.signal.write"],
      username: outsider.username,
    });
    const rest = (path: string) =>
      handleEndpoints({
        config,
        request: new Request(`http://localhost:3006/api${path}`, {
          headers: {
            cookie: "grenmet_session=valid",
            origin: "http://localhost:3006",
          },
        }),
      });
    const own = await rest("/media");
    expect(own.status).toBe(200);
    expect(await own.json()).toMatchObject({ totalDocs: 0 });
    // The picture is the weather service's.
    expect((await rest(`/media/${picture.id}`)).status).toBe(404);
    expect((await rest(`/desk-updates/${draft.id}`)).status).toBe(404);
  });

  describe("two publications in one CMS", () => {
    const gif = Buffer.from("R0lGODlhAQABAAAAACw=", "base64");
    let writer: User;
    let publisher: User;

    const person = (name: string, permissionKeys: string[]) =>
      payload.create({
        draft: true,
        collection: "users",
        data: {
          email: `${name}@example.test`,
          username: name,
          fastapiUserId: `fastapi-${name}`,
          role: "author",
          permissionKeys,
        },
      });
    const as = (user: User) => ({ overrideAccess: false as const, user });
    const upload = (user: User, name: string) =>
      payload.create({
        collection: "media",
        data: { alt: name },
        file: {
          data: gif,
          mimetype: "image/gif",
          name: `${name}.gif`,
          size: gif.length,
        },
        ...as(user),
      });
    const story = (user: User, title: string, extra: object = {}) =>
      payload.create({
        collection: "signal-stories",
        data: {
          title,
          dek: "A standfirst.",
          section: "sport",
          byline: "A. Writer",
          body: body("The story."),
          ...extra,
        } as never,
        draft: false,
        ...as(user),
      });
    const publish = async (
      collection: "signal-briefs" | "signal-stories",
      id: number
    ) =>
      payload.update({
        collection,
        id,
        data: { status: "published" },
        ...as(publisher),
      });
    const slugsOf = async (user: User) =>
      (
        await payload.findByID({ collection: "users", id: user.id, depth: 1 })
      ).tenants?.map((row) => (row.tenant as { slug: string }).slug);

    beforeAll(async () => {
      writer = await person("signal-writer", ["cms.signal.write"]);
      publisher = await person("signal-publisher", [
        "cms.signal.write",
        "cms.signal.publish",
      ]);
    });

    it("puts each account in the publications its keys name", async () => {
      expect(await slugsOf(writer)).toEqual(["signal"]);
      expect(await slugsOf(editor)).toEqual(["gms"]);
    });

    it("keeps a Signal draft from the weather service's staff", async () => {
      const draft = await story(writer, "Swim weekend announced");
      expect(draft.slug).toBe("sport/swim-weekend-announced");
      expect(draft.tenant).toMatchObject({ slug: "signal" });
      const ask = { collection: "signal-stories" as const, ...as(editor) };
      await expect(payload.find(ask)).rejects.toThrow();
      await expect(
        payload.findByID({ ...ask, id: draft.id })
      ).rejects.toThrow();
      await expect(payload.findVersions(ask)).rejects.toThrow();
      await expect(
        payload.update({ ...ask, id: draft.id, data: { title: "Taken" } })
      ).rejects.toThrow();
      await expect(story(editor, "Not ours")).rejects.toThrow();
    });

    it("keeps weather drafts from Signal's staff", async () => {
      const draft = await payload.create({
        collection: "desk-updates",
        data: {
          title: "Only for the desk",
          summary: "Not yet out.",
          body: body("Not yet out."),
        } as never,
        draft: false,
        ...as(editor),
      });
      const found = await payload.find({
        collection: "desk-updates",
        where: { id: { equals: draft.id } },
        ...as(publisher),
      });
      expect(found.totalDocs).toBe(0);
      await expect(
        payload.update({
          collection: "desk-updates",
          id: draft.id,
          data: { title: "Taken" },
          ...as(publisher),
        })
      ).rejects.toThrow();
    });

    it("keeps each publication's files to itself", async () => {
      const ours = await upload(writer, "signal-photo");
      const theirs = await upload(editor, "weather-photo");
      expect(ours.tenant).toMatchObject({ slug: "signal" });
      expect(theirs.tenant).toMatchObject({ slug: "gms" });
      for (const [user, seen, hidden] of [
        [publisher, ours.id, theirs.id],
        [editor, theirs.id, ours.id],
      ] as const) {
        const ids = (
          await payload.find({
            collection: "media",
            limit: 100,
            ...as(user),
          })
        ).docs.map((doc) => doc.id);
        expect(ids).toContain(seen);
        expect(ids).not.toContain(hidden);
        const other = { collection: "media" as const, id: hidden };
        await expect(
          payload.update({ ...other, data: { alt: "Taken" }, ...as(user) })
        ).rejects.toThrow();
        await expect(
          payload.delete({ ...other, ...as(user) })
        ).rejects.toThrow();
      }
      // A Signal story cannot use the weather service's picture.
      await expect(
        story(writer, "Borrowed picture", { heroImage: theirs.id })
      ).rejects.toThrow();
      await expect(
        story(writer, "Own picture", { heroImage: ours.id })
      ).resolves.toMatchObject({ slug: "sport/own-picture" });
    });

    it("publishes only after review, and only with the publisher's key", async () => {
      const draft = await story(writer, "Match moves to Port of Spain");
      const change = (user: User, data: object) =>
        payload.update({
          collection: "signal-stories",
          id: draft.id,
          data: data as never,
          ...as(user),
        });
      await change(writer, { status: "review" });
      await expect(change(writer, { status: "published" })).rejects.toThrow();
      const out = await change(publisher, { status: "published" });
      expect(out.publishedAt).toBeTruthy();
      await expect(change(writer, { title: "After" })).rejects.toThrow();
      // The address is the one readers already have.
      await expect(
        change(publisher, { title: "A new title" })
      ).resolves.toMatchObject({ slug: "sport/match-moves-to-port-of-spain" });
    });

    it("gives a signed-out request none of Signal's content", async () => {
      vi.mocked(readFastApiIdentity).mockResolvedValue(null);
      for (const path of ["/signal-stories", "/signal-briefs", "/tenants"]) {
        const answer = await handleEndpoints({
          config,
          request: new Request(`http://localhost:3006/api${path}`),
        });
        expect([path, answer.status]).toEqual([path, 403]);
      }
    });

    it("gives the public feed only what is on the site, without staff fields", async () => {
      const picture = await upload(writer, "feed-picture");
      const hidden = await story(writer, "Still a draft");
      const live = await story(publisher, "Out now", {
        status: "review",
        heroImage: picture.id,
        sources: [{ label: "The release", url: "https://example.test/a" }],
      });
      await publish("signal-stories", live.id);
      const later = await story(publisher, "Not until next year", {
        status: "review",
        publishAt: new Date(Date.now() + 3e10).toISOString(),
      });
      await publish("signal-stories", later.id);
      const { items, nextPage } = await findSignal(payload, "stories");
      const slugs = items.map((item) => item.slug);
      expect(slugs).toContain(live.slug);
      expect(slugs).not.toContain(hidden.slug);
      expect(slugs).not.toContain(later.slug);
      expect(nextPage).toBeNull();
      const item = items.find(({ slug }) => slug === live.slug);
      expect(Object.keys(item ?? {}).sort()).toEqual([
        "bodyMarkdown",
        "byline",
        "dek",
        "picture",
        "publishedAt",
        "section",
        "slug",
        "sources",
        "tags",
        "title",
        "updatedAt",
      ]);
      expect(item).toMatchObject({
        bodyMarkdown: "The story.",
        picture: {
          alt: "feed-picture",
          caption: null,
          sourceUrl: null,
          licence: null,
        },
        sources: [{ label: "The release", url: "https://example.test/a" }],
      });
      const brief = await payload.create({
        collection: "signal-briefs",
        data: {
          title: "Today",
          dek: "A standfirst.",
          date: "2027-01-02T12:00:00.000Z",
          presenter: "A. Presenter",
          body: body("Good morning."),
          status: "review",
        } as never,
        draft: false,
        ...as(publisher),
      });
      await publish("signal-briefs", brief.id);
      expect((await findSignal(payload, "briefs")).items).toMatchObject([
        { slug: brief.slug, date: "2027-01-02", presenter: "A. Presenter" },
      ]);
    });

    it("logs a change however it is made", async () => {
      const draft = await story(writer, "Selected fields", {
        status: "review",
      });
      await payload.update({
        collection: "signal-stories",
        id: draft.id,
        data: { status: "published" },
        select: { dek: true },
        ...as(publisher),
      });
      const actions = async () =>
        (
          await payload.find({
            collection: "publication-log",
            sort: "id",
            where: {
              collection: { equals: "signal-stories" },
              documentId: { equals: String(draft.id) },
            },
          })
        ).docs.map((row) => [row.action, row.title]);
      expect(await actions()).toEqual([["published", "Selected fields"]]);
      const { docs } = await payload.findVersions({
        collection: "signal-stories",
        where: { parent: { equals: draft.id } },
      });
      // Only a web request can ask to restore "as a draft".
      vi.mocked(readFastApiIdentity).mockResolvedValue({
        email: publisher.email,
        fastapiUserId: publisher.fastapiUserId,
        isSuperuser: false,
        permissionKeys: ["cms.signal.write", "cms.signal.publish"],
        username: publisher.username,
      });
      const answer = await handleEndpoints({
        config,
        request: new Request(
          `http://localhost:3006/api/signal-stories/versions/${docs[0]?.id}?draft=true`,
          {
            method: "POST",
            headers: {
              cookie: "grenmet_session=valid",
              origin: "http://localhost:3006",
            },
          }
        ),
      });
      expect(answer.status).toBe(400);
      expect(await answer.text()).toContain("not as a draft");
      await payload.delete({
        collection: "signal-stories",
        id: draft.id,
        ...as(publisher),
      });
      expect(await actions()).toEqual([
        ["published", "Selected fields"],
        ["unpublished", "Selected fields"],
      ]);
    });

    it("logs from the stored row, whatever the request sent", async () => {
      const live = await story(writer, "Stored row", { status: "review" });
      await publish("signal-stories", live.id);
      const change = (data: object) =>
        payload.update({
          collection: "signal-stories",
          id: live.id,
          data: data as never,
          ...as(publisher),
        });
      await expect(change({ unpublishAt: 0 })).rejects.toThrow();
      // An id in the body does not choose the record that is logged.
      await change({ id: live.id + 1000, status: "draft" });
      const { docs } = await payload.find({
        collection: "publication-log",
        sort: "id",
        where: { title: { equals: "Stored row" } },
      });
      expect(docs.map((row) => [row.action, row.documentId])).toEqual([
        ["published", String(live.id)],
        ["unpublished", String(live.id)],
      ]);
    });

    it("stores the show and take-off times it checked", async () => {
      const draft = await story(writer, "Early years", { status: "review" });
      const change = (data: object) =>
        payload.update({
          collection: "signal-stories",
          id: draft.id,
          data: data as never,
          ...as(publisher),
        });
      for (const name of ["publishAt", "unpublishAt"])
        await expect(
          change({ [name]: "0049-01-01T00:00:00.000Z" })
        ).rejects.toThrow();
      // Node reads this one as 2032, so that is what is kept.
      await expect(
        change({ publishAt: "0032-01-01 00:00:00Z" })
      ).resolves.toMatchObject({ publishAt: "2032-01-01T00:00:00.000Z" });
    });

    it("logs a weather post taken down by a bulk delete", async () => {
      const post = await payload.create({
        collection: "desk-updates",
        data: {
          title: "Bulk removed",
          summary: "Out now.",
          body: body("Out now."),
          status: "review",
        } as never,
        draft: false,
        ...as(editor),
      });
      await payload.update({
        collection: "desk-updates",
        id: post.id,
        data: { status: "published" },
        ...as(editor),
      });
      await payload.delete({
        collection: "desk-updates",
        where: { id: { equals: post.id } },
        ...as(editor),
      });
      const { docs } = await payload.find({
        collection: "publication-log",
        sort: "id",
        where: { title: { equals: "Bulk removed" } },
      });
      expect(docs.map((row) => row.action)).toEqual([
        "published",
        "unpublished",
      ]);
    });

    it("logs Signal publishing for Signal's publishers only", async () => {
      const live = await story(publisher, "Logged story", { status: "review" });
      await publish("signal-stories", live.id);
      const log = async (user: User) =>
        (
          await payload.find({
            collection: "publication-log",
            limit: 200,
            ...as(user),
          })
        ).docs;
      const seen = await log(publisher);
      expect(seen).toContainEqual(
        expect.objectContaining({
          action: "published",
          collection: "signal-stories",
          documentId: String(live.id),
          title: "Logged story",
        })
      );
      expect(seen.every((row) => row.collection.startsWith("signal-"))).toBe(
        true
      );
      expect(
        (await log(editor)).some((row) => row.collection.startsWith("signal-"))
      ).toBe(false);
      await expect(log(writer)).rejects.toThrow();
    });

    it("imports sourced stories once, as drafts at their old addresses", async () => {
      const file = (status: string) =>
        [
          "---",
          'title: "A title that differs from the file name"',
          'dek: "A standfirst."',
          'author: "Source: an office"',
          'publishedAt: "2026-10-03"',
          `reviewStatus: "${status}"`,
          'sources: [{"label": "The release", "url": "https://example.test/a"}]',
          "---",
          "",
          "## The dates",
          "",
          "A **four-day** event. [The other story](/sport/other).",
        ].join("\n");
      const files = [
        {
          folder: "sport",
          name: "old-address",
          source: file("editorial-preview"),
        },
        { folder: "sport", name: "invented", source: file("sample") },
      ];
      expect(await importSignal(payload, publisher, files)).toEqual([
        "sport/old-address",
      ]);
      expect(await importSignal(payload, publisher, files)).toEqual([]);
      const { docs } = await payload.find({
        collection: "signal-stories",
        where: { slug: { equals: "sport/old-address" } },
      });
      expect(docs[0]).toMatchObject({
        status: "draft",
        byline: "Source: an office",
        publishedAt: "2026-10-03T12:00:00.000Z",
        tenant: { slug: "signal" },
        sources: [{ label: "The release" }],
      });
      expect(JSON.stringify(docs[0]?.body)).toContain("/sport/other");
    });

    it("imports each story's photo once, with its credit and licence", async () => {
      const source = [
        "---",
        'title: "With a photo"',
        'dek: "A standfirst."',
        'author: "Source: an office"',
        'publishedAt: "2026-10-03"',
        'reviewStatus: "editorial-preview"',
        "---",
        "",
        "Text.",
      ].join("\n");
      const files = ["photo-one", "photo-two"].map((name) => ({
        folder: "sport",
        name,
        source,
      }));
      // A one-pixel PNG of the test's own, not a file of the Signal app.
      const picturePath = join(tmpdir(), "signal-import-photo.png");
      await writeFile(
        picturePath,
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpXHwAAAABJRU5ErkJggg==",
          "base64"
        )
      );
      const photo = {
        alt: "A market stall",
        caption: "File photo. Not the event.",
        credit: "A. Photographer",
        filePath: picturePath,
        source: "https://example.test/original",
        license: { label: "CC BY 4.0", url: "https://example.test/licence" },
      };
      await importSignal(payload, publisher, files, {
        "sport/photo-one": photo,
        "sport/photo-two": photo,
      });
      const stored = await payload.count({
        collection: "media",
        where: { sourceUrl: { equals: photo.source } },
      });
      expect(stored.totalDocs).toBe(1);
      const { docs } = await payload.find({
        collection: "signal-stories",
        where: { slug: { in: ["sport/photo-one", "sport/photo-two"] } },
      });
      expect(docs).toMatchObject([
        { heroImage: { caption: photo.caption, tenant: { slug: "signal" } } },
        { heroImage: { licenceName: "CC BY 4.0" } },
      ]);
    });

    const signedOut = (path: string) => {
      vi.mocked(readFastApiIdentity).mockResolvedValue(null);
      return handleEndpoints({
        config,
        request: new Request(`http://localhost:3006/api${path}`),
      });
    };
    const from = (page: string) => ({
      req: {
        headers: new Headers({
          referer: `http://localhost:3006/admin/${page}`,
          cookie: "payload-tenant=1",
        }),
      },
    });

    it("opens only weather files to a signed-out request", async () => {
      const ours = await upload(writer, "unpublished-signal");
      const theirs = await upload(editor, "public-weather");
      expect((await signedOut(`/media/${ours.id}`)).status).toBe(404);
      expect((await signedOut(`/media/${theirs.id}`)).status).toBe(200);
    });

    it("files an upload under the publication of the page it came from", async () => {
      const both = await person("both-offices", [
        "cms.article.create",
        "cms.signal.write",
      ]);
      const add = async (page: string, tenant: "gms" | "signal") =>
        payload.create({
          collection: "media",
          data: { alt: page, tenant: (await tenantIds(payload))[tenant] },
          file: {
            data: gif,
            mimetype: "image/gif",
            name: "page.gif",
            size: gif.length,
          },
          ...as(both),
          ...from(page),
        });
      await expect(
        add("collections/desk-updates/create", "signal")
      ).resolves.toMatchObject({ tenant: { slug: "gms" } });
      await expect(
        add("collections/signal-stories/create", "gms")
      ).resolves.toMatchObject({ tenant: { slug: "signal" } });
      await expect(
        add("collections/media/create", "signal")
      ).resolves.toMatchObject({ tenant: { slug: "signal" } });
      await expect(story(both, "No publication picked")).resolves.toMatchObject(
        { tenant: { slug: "signal" } }
      );
    });

    it("keeps Signal's pictures off weather posts and pages", async () => {
      const superuser = await payload.create({
        draft: true,
        collection: "users",
        data: {
          email: "root@example.test",
          username: "root",
          fastapiUserId: "fastapi-root",
          role: "editor",
          isSuperuser: true,
        },
      });
      const signal = await upload(writer, "signal-only-picture");
      const post = (image: number) =>
        payload.create({
          collection: "desk-updates",
          data: {
            title: `Picture ${image}`,
            summary: "A summary.",
            body: body("Text."),
            image,
          } as never,
          draft: false,
          ...as(superuser),
        });
      await expect(post(signal.id)).rejects.toThrow();
      await expect(
        payload.updateGlobal({
          slug: "card-pictures",
          data: {
            marine: { image: signal.id, credit: "Photo: A. Example" },
          } as never,
          ...as(superuser),
        })
      ).rejects.toThrow();
    });

    it("gives a file added without a publication to the weather service", async () => {
      const file = await upload(editor, "before-publications");
      await payload.db.updateOne({
        collection: "media",
        id: file.id,
        data: { tenant: null },
      });
      await fillFilePublications(payload);
      await expect(
        payload.findByID({ collection: "media", id: file.id, depth: 1 })
      ).resolves.toMatchObject({ tenant: { slug: "gms" } });
    });

    it("keeps each publication's locks to its own records", async () => {
      const draft = await story(writer, "Being edited");
      const post = await payload.create({
        collection: "desk-updates",
        data: {
          title: "Being edited by the desk",
          summary: "A summary.",
          body: body("Text."),
        } as never,
        draft: false,
        ...as(editor),
      });
      const photo = await upload(editor, "locked-photo");
      const lock = (user: User, relationTo: string, value: number) =>
        payload.create({
          collection: "payload-locked-documents",
          data: {
            document: { relationTo, value },
            user: { relationTo: "users", value: user.id },
          } as never,
          ...as(user),
        });
      const signalLock = await lock(writer, "signal-stories", draft.id);
      const weatherLock = await lock(editor, "desk-updates", post.id);
      const fileLock = await lock(editor, "media", photo.id);
      await expect(lock(editor, "signal-stories", draft.id)).rejects.toThrow();
      await expect(lock(writer, "desk-updates", post.id)).rejects.toThrow();
      await expect(lock(writer, "media", photo.id)).rejects.toThrow();
      const seenBy = async (user: User) =>
        (
          await payload.find({
            collection: "payload-locked-documents",
            limit: 100,
            ...as(user),
          })
        ).docs.map((doc) => doc.id);
      expect(await seenBy(writer)).toEqual([signalLock.id]);
      expect((await seenBy(publisher)).includes(signalLock.id)).toBe(true);
      expect(await seenBy(editor)).toEqual(
        expect.arrayContaining([weatherLock.id, fileLock.id])
      );
      expect(await seenBy(editor)).not.toContain(signalLock.id);
      for (const [user, id] of [
        [editor, signalLock.id],
        [writer, weatherLock.id],
        [publisher, fileLock.id],
      ] as const)
        await expect(
          payload.delete({
            collection: "payload-locked-documents",
            id,
            ...as(user),
          })
        ).rejects.toThrow();
    });

    it("checks every part of a lock request", async () => {
      const draft = await story(writer, "Locked with care");
      const second = await person("second-editor", [
        "cms.article.create",
        "cms.article.edit.all",
        "cms.article.manage",
      ]);
      const holder = (user: User) => ({ relationTo: "users", value: user.id });
      const record = { relationTo: "signal-stories", value: draft.id };
      const add = (user: User, data: object) =>
        payload.create({
          collection: "payload-locked-documents",
          data: data as never,
          ...as(user),
        });
      const change = (user: User, id: number, data: object) =>
        payload.update({
          collection: "payload-locked-documents",
          id,
          data: data as never,
          ...as(user),
        });
      for (const data of [
        { document: record, globalSlug: "homepage", user: holder(editor) },
        { document: record, user: holder(editor) },
        {
          document: { relationTo: ["signal-stories"], value: draft.id },
          user: holder(editor),
        },
        { globalSlug: "homepage", user: holder(second) },
        { globalSlug: "no-such-page", user: holder(editor) },
        { user: holder(editor) },
      ])
        await expect(add(editor, data)).rejects.toThrow();
      await expect(
        add(writer, { globalSlug: "homepage", user: holder(writer) })
      ).rejects.toThrow();
      const page = await add(editor, {
        globalSlug: "homepage",
        user: holder(editor),
      });
      // A colleague takes it over, as themselves only.
      await expect(
        change(second, page.id, { user: holder(author) })
      ).rejects.toThrow();
      await expect(
        change(writer, page.id, { user: holder(writer) })
      ).rejects.toThrow();
      await expect(
        change(second, page.id, { document: record })
      ).rejects.toThrow();
      // The record a lock is on does not change, and a lock is not copied.
      for (const data of [{ document: record }, { globalSlug: "homepage" }])
        await expect(change(editor, page.id, data)).rejects.toThrow();
      await expect(add(editor, { globalSlug: "homepage" })).rejects.toThrow();
      await expect(
        payload.duplicate({
          collection: "payload-locked-documents",
          id: page.id,
          ...as(editor),
        })
      ).rejects.toThrow();
      await expect(
        change(second, page.id, { user: holder(second) })
      ).resolves.toMatchObject({ id: page.id });
    });

    it("shows colleagues a lock on their publication's file", async () => {
      const colleague = await person("desk-colleague", ["cms.article.create"]);
      const photo = await upload(editor, "colleague-photo");
      const held = await payload.create({
        collection: "payload-locked-documents",
        data: {
          document: { relationTo: "media", value: photo.id },
          user: { relationTo: "users", value: editor.id },
        } as never,
        ...as(editor),
      });
      const seen = async (user: User) =>
        (
          await payload.find({
            collection: "payload-locked-documents",
            limit: 100,
            ...as(user),
          })
        ).docs.map((doc) => doc.id);
      expect(await seen(colleague)).toContain(held.id);
      expect(await seen(writer)).not.toContain(held.id);
    });

    it("asks for a lock only for a record the person may change", async () => {
      const draft = await story(writer, "Form state");
      const superEditor = await person("home-editor", [
        "cms.article.create",
        "cms.homepage.manage",
      ]);
      const build = vi.fn().mockResolvedValue({});
      const ask = async (user: User, args: object) => {
        build.mockClear();
        await lockingFormState(build)({
          ...args,
          permissions: { canAccessAdmin: true },
          req: await createLocalReq(
            { user: { ...user, collection: "users" } },
            payload
          ),
          returnLockStatus: true,
        } as never);
        return build.mock.calls[0]?.[0].returnLockStatus;
      };
      const record = { collectionSlug: "signal-stories", id: draft.id };
      expect(await ask(writer, record)).toBe(true);
      expect(await ask(editor, record)).toBe(false);
      expect(await ask(writer, { globalSlug: "homepage" })).toBe(false);
      expect(await ask(writer, { ...record, globalSlug: "homepage" })).toBe(
        false
      );
      expect(await ask(writer, { collectionSlug: "signal-stories" })).toBe(
        false
      );
      expect(await ask(editor, { globalSlug: "homepage" })).toBe(false);
      expect(await ask(superEditor, { globalSlug: "homepage" })).toBe(true);
      const post = await payload.create({
        collection: "desk-updates",
        data: {
          title: "Form state for the desk",
          summary: "A summary.",
          body: body("Text."),
        } as never,
        draft: false,
        ...as(editor),
      });
      expect(
        await ask(editor, { collectionSlug: "desk-updates", id: post.id })
      ).toBe(true);
      expect(await ask(writer, { ...record, id: 999_999 })).toBe(false);
      await expect(
        lockingFormState(build)({ req: {} } as never)
      ).rejects.toThrow();
    });

    describe("GAA news", () => {
      const write = "gaanews.articles.write";
      const manage = "gaanews.articles.publish";
      const collection = "gaa-news" as const;
      let journalist: User;
      let chief: User;
      const draft = (user: User, title: string, extra: object = {}) =>
        payload.create({
          collection,
          data: {
            title,
            summary: "Fixture summary",
            body: body("Fixture body"),
            ...extra,
          } as never,
          ...as(user),
        });
      const change = (user: User, id: number, data: object) =>
        payload.update({ collection, id, data, ...as(user) });
      beforeAll(async () => {
        journalist = await person("gaa-writer", [write]);
        chief = await person("gaa-publisher", [write, manage]);
      });

      it("clears GAA membership with a deleted account", async () => {
        const leaver = await payload.create({
          collection: "users",
          draft: true,
          data: {
            username: "former",
            email: "former@example.test",
            role: "author",
            fastapiUserId: randomUUID(),
            permissionKeys: [write, manage],
          },
        });
        const article = await draft(leaver, "Fixture retained");
        vi.stubEnv(
          "CMS_SSO_CLIENT_SECRET",
          "integration-test-only-client-secret-32"
        );
        vi.stubGlobal("fetch", () =>
          Promise.resolve(Response.json({ deleted: [leaver.fastapiUserId] }))
        );
        try {
          expect(await forgetDeletedAccounts(payload)).toBe(1);
          expect(await slugsOf(leaver)).toEqual([]);
          expect(
            await payload.findByID({ collection, id: article.id, ...as(chief) })
          ).toMatchObject({ title: "Fixture retained" });
        } finally {
          vi.unstubAllGlobals();
        }
      });
      it("asks for letters or numbers in a title, which makes the address", async () => {
        await expect(draft(journalist, "???")).rejects.toMatchObject({
          data: {
            errors: expect.arrayContaining([
              expect.objectContaining({
                message: "Use letters or numbers in the title.",
                path: "title",
              }),
            ]),
          },
        });
      });
      it("does not list its people to another publication", async () => {
        const weather = await person("weather-manager", ["cms.article.manage"]);
        const { docs } = await payload.find({
          collection: "users",
          where: { id: { in: [journalist.id, weather.id] } },
          ...as(weather),
        });
        expect(docs.map(({ id }) => id)).toEqual([weather.id]);
      });
      it("requires review and a publisher, and preserves an address after takedown", async () => {
        const article = await draft(journalist, "Fixture one");
        expect(article.tenant).toMatchObject({ slug: "gaa" });
        const other = await person("second-gaa-writer", [write]);
        await expect(
          change(other, article.id, { title: "Changed" })
        ).rejects.toThrow();
        await expect(
          change(chief, article.id, { status: "published" })
        ).rejects.toThrow();
        const review = await change(journalist, article.id, {
          title: "Fixture two",
          status: "review",
        });
        expect(review.slug).toBe("fixture-two");
        await expect(
          change(journalist, article.id, { status: "published" })
        ).rejects.toThrow();
        await change(chief, article.id, { status: "published" });
        await expect(
          change(journalist, article.id, { status: "draft" })
        ).rejects.toThrow();
        await expect(
          payload.delete({ collection, id: article.id, ...as(journalist) })
        ).rejects.toThrow();
        await change(chief, article.id, { status: "draft", publishedAt: null });
        expect(
          (
            await change(chief, article.id, {
              title: "Fixture three",
              slug: "new",
            })
          ).slug
        ).toBe("fixture-two");
        const log = (user: User) =>
          payload.find({
            collection: "publication-log",
            where: {
              documentId: { equals: String(article.id) },
              collection: { equals: collection },
            },
            ...as(user),
          });
        expect((await log(chief)).docs.map((row) => row.action).sort()).toEqual(
          ["published", "unpublished"]
        );
        await expect(log(journalist)).rejects.toThrow();
        for (const user of [publisher, editor])
          expect((await log(user)).docs).toEqual([]);
      });

      it("separates drafts, ids, versions, locks, files and tenant choices in all directions", async () => {
        const news = await draft(journalist, "Fixture four");
        const weather = await payload.create({
          collection: "desk-updates",
          data: {
            title: "Fixture",
            summary: "Fixture",
            body: body("Fixture"),
          } as never,
          ...as(editor),
        });
        const signal = await story(writer, "Fixture five");
        const sides = [
          [chief, collection, news.id, "gaa"],
          [editor, "desk-updates", weather.id, "gms"],
          [publisher, "signal-stories", signal.id, "signal"],
        ] as const;
        const lock = (user: User, target: string, id: number) =>
          payload.create({
            collection: "payload-locked-documents",
            data: {
              document: { relationTo: target, value: id },
              user: { relationTo: "users", value: user.id },
            } as never,
            ...as(user),
          });
        for (const [owner, target, id, slug] of sides) {
          const file = await upload(owner, `fixture-${slug}`);
          const held = await lock(owner, target, id);
          const choices = await payload.find({
            collection: "tenants",
            ...as(owner),
          });
          expect(choices.docs.map((t) => t.slug)).toEqual([slug]);
          for (const [user] of sides) {
            if (user === owner) continue;
            const ask = { collection: target, ...as(user) };
            await expect(payload.findByID({ ...ask, id })).rejects.toThrow();
            await expect(payload.findVersions(ask)).rejects.toThrow();
            await expect(
              payload.update({ ...ask, id, data: { title: "Changed" } })
            ).rejects.toThrow();
            await expect(
              payload.findByID({
                collection: "media",
                id: file.id,
                ...as(user),
              })
            ).rejects.toThrow();
            await expect(
              payload.update({
                collection: "media",
                id: file.id,
                data: { alt: "Changed" },
                ...as(user),
              })
            ).rejects.toThrow();
            await expect(lock(user, target, id)).rejects.toThrow();
            await expect(
              payload.findByID({
                collection: "payload-locked-documents",
                id: held.id,
                ...as(user),
              })
            ).rejects.toThrow();
            await expect(
              payload.delete({
                collection: "payload-locked-documents",
                id: held.id,
                ...as(user),
              })
            ).rejects.toThrow();
          }
          await payload.delete({
            collection: "payload-locked-documents",
            id: held.id,
            ...as(owner),
          });
        }
        for (const user of [
          editor,
          publisher,
          { ...editor, isSuperuser: true },
        ]) {
          await expect(
            payload.find({ collection, ...as(user) })
          ).rejects.toThrow();
          await expect(draft(user, "Fixture six")).rejects.toThrow();
          await expect(
            payload.delete({ collection, id: news.id, ...as(user) })
          ).rejects.toThrow();
        }
        expect(isPreviewCollection(collection)).toBe(false);
        expect((await config).graphQL.disable).toBe(true);
      });

      it("checks even a dual editor's cover and gives the build only live, dated or explicitly undated items", async () => {
        const both = await person("dual-editor", [
          write,
          manage,
          "cms.article.create",
          "cms.signal.write",
        ]);
        for (const user of [editor, writer]) {
          const file = await upload(user, `foreign-${user.id}`);
          await payload.update({
            collection: "media",
            id: file.id,
            data: { credit: "Example" },
          });
          await expect(
            draft(both, "Wrong cover", { cover: file.id })
          ).rejects.toThrow();
        }
        // Nothing says whose file this is, and it could not be moved afterwards.
        await expect(upload(both, "nobody-picked")).rejects.toThrow();
        const ours = await upload(journalist, "fixture-cover");
        const ids = await tenantIds(payload);
        await expect(
          payload.update({
            collection: "media",
            id: ours.id,
            data: { tenant: ids.gms },
            ...as(both),
          })
        ).rejects.toThrow();
        const rawFile = () => signedOut(`/media/file/${ours.filename}`);
        vi.mocked(gaaNewsOpen).mockResolvedValue(true);
        expect((await rawFile()).status).toBe(404);
        expect((await signedOut(`/media/${ours.id}`)).status).toBe(404);
        await expect(
          draft(chief, "No credit", { cover: ours.id })
        ).rejects.toThrow();
        await payload.update({
          collection: "media",
          id: ours.id,
          data: { credit: "Example" },
          ...as(journalist),
        });
        await expect(
          draft(chief, "Bad date", { articleDate: "2026-02-29" })
        ).rejects.toThrow();
        const live = async (title: string, extra: object = {}) => {
          const item = await draft(journalist, title, {
            ...extra,
            status: "review",
          });
          await change(chief, item.id, { status: "published" });
        };
        await live("Undated");
        await live("Earlier", { articleDate: "2000-02-29" });
        await live("Later", { articleDate: "2001-02-28", cover: ours.id });
        await live("Future", { publishAt: "2099-01-01T00:00:00Z" });
        await live("Ended", { unpublishAt: "2001-01-01T00:00:00Z" });
        await expect(
          payload.find({ collection, overrideAccess: false })
        ).rejects.toThrow();
        const visible = await rawFile();
        expect(visible.status).toBe(200);
        expect(visible.headers.get("cache-control")).toContain("no-store");
        vi.mocked(gaaNewsOpen).mockResolvedValue(false);
        expect((await rawFile()).status).toBe(404);
        const result = await findGaaNews(payload);
        expect(result.items.map((i) => i.publishedAt)).toEqual([
          "2001-02-28",
          "2000-02-29",
          null,
        ]);
        expect(result.items[0]).toEqual({
          slug: "later",
          title: "Later",
          summary: "Fixture summary",
          content: "Fixture body",
          publishedAt: "2001-02-28",
          cover: {
            alt: "fixture-cover",
            credit: "Example",
            url: expect.any(String),
          },
        });
        expect(result.items[2]?.cover).toBeNull();
        expect(result.nextPage).toBeNull();
        await expect(
          payload.update({
            collection: "media",
            id: ours.id,
            data: { alt: "Other" },
            ...as(journalist),
          })
        ).rejects.toThrow();
      });
    });
    it("puts an account's publications right at its next sign-in", async () => {
      const ids = await tenantIds(payload);
      // A save recomputes them from the keys, so write the wrong one beneath it.
      await payload.db.updateOne({
        collection: "users",
        id: writer.id,
        data: { tenants: [{ id: randomUUID(), tenant: ids.gms }] },
      });
      expect(await slugsOf(writer)).toEqual(["gms"]);
      vi.mocked(readFastApiIdentity).mockResolvedValue({
        email: writer.email,
        fastapiUserId: writer.fastapiUserId,
        isSuperuser: false,
        permissionKeys: writer.permissionKeys as string[],
        username: writer.username,
      });
      await handleEndpoints({
        config,
        request: new Request("http://localhost:3006/api/users/me", {
          headers: {
            cookie: "grenmet_session=valid",
            origin: "http://localhost:3006",
          },
        }),
      });
      expect(await slugsOf(writer)).toEqual(["signal"]);
    });
  });
});
