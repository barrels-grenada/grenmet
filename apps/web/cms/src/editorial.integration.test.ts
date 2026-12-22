import { randomUUID } from "node:crypto";
import { postgresAdapter } from "@payloadcms/db-postgres";
import { sql } from "@payloadcms/db-postgres/drizzle";
import { lexicalEditor } from "@payloadcms/richtext-lexical";
import type { Payload } from "payload";
import { buildConfig, getPayload, handleEndpoints } from "payload";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DeskUpdates } from "./collections/desk-updates";
import { Media } from "./collections/media";
import { PublicationLog } from "./collections/publication-log";
import { Questions } from "./collections/questions";
import { Stories } from "./collections/stories";
import { Users } from "./collections/users";
import { testDatabaseUrl } from "./env";
import { CardPictures } from "./globals/card-pictures";
import { Homepage } from "./globals/homepage";
import { readFastApiIdentity } from "./lib/fastapi-identity";
import { findArticles, findHomepage } from "./lib/public-feed";
import { liveWhere } from "./lib/publication-window";
import type { DeskUpdate, User } from "./payload-types";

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
        Media,
        Users,
        PublicationLog,
      ],
      globals: [CardPictures, Homepage],
      admin: { user: "users", importMap: { autoGenerate: false } },
      graphQL: { disable: true },
      typescript: { autoGenerate: false },
    });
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
    expect(visible.docs[0]?.body).toEqual(body("Check supplies"));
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
      overrideAccess: false,
      where: liveWhere(new Date(), {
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

  describe("media and settings through the REST route", () => {
    let writer: User;
    let other: User;
    const gif = Buffer.from("R0lGODlhAQABAAAAACw=", "base64");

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
      expect(await rename(file.id, undefined)).toBe(403);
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
});
