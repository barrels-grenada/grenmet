import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import type { Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseEnv } from "@/env";
import { CMS_SNAPSHOT, newestNewsFirst } from "@/lib/news";
import { writeCmsNews } from "../../scripts/cms-content.mjs";

const png = await sharp({
  create: { width: 4, height: 3, channels: 3, background: "#123456" },
})
  .png()
  .toBuffer();
const article = {
  slug: "test-article",
  title: "Invented article",
  summary: "An invented summary.",
  content: "An invented story.",
  publishedAt: "2032-02-29",
  cover: null,
};
const cover = {
  url: "/media/Example%20Cover.png",
  alt: "Colour sample",
  credit: "Example studio",
};
const settings = { GAA_SHOW_NEWS: "true" };
const pathname = "/api/public/gaa-news?page=";
const first = `${pathname}1`;
const second = `${pathname}2`;
const LOCAL_PICTURE = /^\/cms-news\/[a-f0-9]{32}\.webp$/u;

describe("GAA CMS news build", () => {
  let root: string;
  let server: Server;
  let base: string;
  let requests: string[];
  let respond: (url: string, response: ServerResponse) => void;
  const snapshot = () => readFile(path.join(root, CMS_SNAPSHOT), "utf8");
  const read = (options = { ...settings, GAA_CMS_URL: base }) =>
    writeCmsNews(root, parseEnv(options));
  const page = (
    response: ServerResponse,
    items: unknown[],
    nextPage: unknown
  ) => response.end(JSON.stringify({ items, nextPage }));

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "gaa-cms-"));
    await mkdir(path.join(root, "public"));
    await mkdir(path.dirname(path.join(root, CMS_SNAPSHOT)));
    await writeFile(path.join(root, CMS_SNAPSHOT), "null");
    requests = [];
    respond = (_, response) => page(response, [article], null);
    server = createServer((request, response) => {
      requests.push(request.url ?? "");
      respond(request.url ?? "", response);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
  });

  it("uses the files, without a request, when the address or switch is off", async () => {
    await mkdir(path.join(root, "public/cms-news"));
    await read({ ...settings, GAA_CMS_URL: "" });
    await read({ GAA_SHOW_NEWS: "false", GAA_CMS_URL: base });
    expect(requests).toEqual([]);
    expect(await snapshot()).toBe("null");
    await expect(
      readdir(path.join(root, "public/cms-news"))
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("takes both pages, preserves the calendar date and saves a local cover", async () => {
    respond = (url, response) => {
      if (url === cover.url) {
        response.setHeader("Content-Type", "image/png").end(png);
        return;
      }
      if (url === first) {
        page(response, [{ ...article, slug: "undated", publishedAt: null }], 2);
        return;
      }
      page(response, [{ ...article, cover }], null);
    };
    await read();
    expect(requests).toEqual([first, second, cover.url]);
    const [dated, undated] = newestNewsFirst(JSON.parse(await snapshot()));
    expect(dated).toMatchObject({
      publishedAt: "2032-02-29",
      cover: {
        src: expect.stringMatching(LOCAL_PICTURE),
        alt: cover.alt,
        credit: cover.credit,
        width: 4,
        height: 3,
      },
    });
    expect(undated).toMatchObject({ slug: "undated", cover: null });
    expect(undated).not.toHaveProperty("publishedAt");
    const [file] = await readdir(path.join(root, "public/cms-news"));
    const bytes = await readFile(
      path.join(root, "public/cms-news", file ?? "missing")
    );
    expect(bytes.subarray(8, 12).toString()).toBe("WEBP");

    respond = (_, response) => page(response, [], null);
    await read();
    expect(await snapshot()).toBe("[]");
    expect(await readdir(path.join(root, "public/cms-news"))).toEqual([]);
  });

  it.each([404, 503])(
    "stops on HTTP %s after a complete first page",
    async (status) => {
      respond = (url, response) => {
        if (url === first) page(response, [article], 2);
        else response.writeHead(status).end();
      };
      await expect(read()).rejects.toThrow(
        `feed page 2 answered HTTP ${status}`
      );
      expect(requests).toEqual([first, second]);
      expect(await snapshot()).toBe("null");
    }
  );

  it("reports the switch on a 404 and never follows a redirect", async () => {
    respond = (_, response) => response.writeHead(404).end();
    await expect(read()).rejects.toThrow(
      "the CMS news switch is off or unavailable"
    );
    respond = (_, response) =>
      response.writeHead(302, { Location: `${base}/elsewhere` }).end();
    await expect(read()).rejects.toThrow("redirect");
    expect(requests).toEqual([first, first]);
  });

  it("rejects duplicate slugs across consecutive pages", async () => {
    respond = (url, response) =>
      page(response, [article], url === first ? 2 : null);
    await expect(read()).rejects.toThrow("duplicate slug test-article");
    expect(await snapshot()).toBe("null");
  });

  it.each([1, 3, "2", undefined])(
    "rejects an invalid nextPage of %s",
    async (nextPage) => {
      respond = (_, response) => page(response, [article], nextPage);
      await expect(read()).rejects.toThrow("nextPage");
      expect(requests).toEqual([first]);
    }
  );

  it("rejects an empty intermediate page and unreadable JSON", async () => {
    respond = (_, response) => page(response, [], 2);
    await expect(read()).rejects.toThrow("nonempty page");
    respond = (_, response) => response.end("{broken");
    await expect(read()).rejects.toThrow("invalid JSON");
  });

  it.each([
    ["slug", "../invented"],
    ["title", " "],
    ["summary", 12],
    ["content", " "],
    ["publishedAt", "2031-02-29"],
    ["publishedAt", "2032-02-29T00:00:00Z"],
    ["cover", { ...cover, alt: "" }],
    ["cover", { ...cover, credit: "" }],
  ])("rejects an invalid %s field", async (field, value) => {
    respond = (_, response) =>
      page(response, [{ ...article, [field as string]: value }], null);
    await expect(read()).rejects.toThrow(`items.0.${field}`);
  });

  it.each([
    "other.test/a.png",
    "ftp://127.0.0.1",
    "http://example.test",
    "https://name:demo-token@example.test",
  ])("rejects CMS address %s before a request", async (GAA_CMS_URL) => {
    await expect(read({ ...settings, GAA_CMS_URL })).rejects.toThrow(
      "CMS address"
    );
    expect(requests).toEqual([]);
  });

  it("rejects a foreign cover before issuing its request", async () => {
    // Alternate hostname, same port: a weakened origin check would hit this test server.
    respond = (url, response) => {
      if (url === first)
        page(
          response,
          [
            {
              ...article,
              cover: {
                ...cover,
                url: `${base.replace("127.0.0.1", "localhost")}${cover.url}`,
              },
            },
          ],
          null
        );
      else response.setHeader("Content-Type", "image/png").end(png);
    };
    await expect(read()).rejects.toThrow("must be on the CMS origin");
    expect(requests).toEqual([first]);
    expect(await snapshot()).toBe("null");
  });

  it.each([
    ["redirect", 302, "image/png", ""],
    ["HTTP 404", 404, "image/png", ""],
    ["unsupported", 200, "image/svg+xml", "<svg/>"],
    ["decodable", 200, "image/png", "plain text"],
    ["decodable", 200, "image/jpeg", png],
    ["8 MiB", 200, "image/png", Buffer.alloc(8 * 1024 * 1024 + 1)],
  ] as const)("omits a cover with %s", async (reason, status, type, body) => {
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    respond = (url, response) => {
      if (url === first) page(response, [{ ...article, cover }], null);
      else
        response
          .writeHead(status, {
            "Content-Type": type,
            Location: `${base}/elsewhere`,
          })
          .end(body);
    };
    await read();
    expect(warning).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(
        new RegExp(`test-article: cover omitted .*${reason}`, "u")
      )
    );
    expect(JSON.parse(await snapshot())).toMatchObject([
      { slug: article.slug, cover: null, markdown: article.content },
    ]);
    expect(requests).toEqual([first, cover.url]);
  });

  it.each(["foreign redirect", "sign-in"])(
    "fails the build for a cover with %s",
    async (reason) => {
      const foreign = base.replace("127.0.0.1", "localhost");
      respond = (url, response) => {
        if (url === first) {
          const address =
            reason === "sign-in"
              ? base.replace("://", "://example:sample@") + cover.url
              : cover.url;
          page(
            response,
            [{ ...article, cover: { ...cover, url: address } }],
            null
          );
        } else {
          response.writeHead(302, { Location: foreign + cover.url }).end();
        }
      };
      await expect(read()).rejects.toThrow(
        "must be on the CMS origin without a sign-in"
      );
      expect(requests).toEqual(
        reason === "sign-in" ? [first] : [first, cover.url]
      );
      expect(await snapshot()).toBe("null");
    }
  );

  it("bounds simultaneous slow covers and still reads healthy covers queued behind them", async () => {
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
      timeout(ms === 5000 ? 300 : ms)
    );
    const slowCount = 16;
    let active = 0;
    let peak = 0;
    respond = (url, response) => {
      if (url === first) {
        page(
          response,
          Array.from({ length: slowCount + 2 }, (_, index) => ({
            ...article,
            slug: `example-${index}`,
            cover: { ...cover, url: `/media/${index}` },
          })),
          null
        );
      } else if (Number(url.split("/").at(-1)) < slowCount) {
        active += 1;
        peak = Math.max(peak, active);
        response.on("close", () => {
          active -= 1;
        });
      } else {
        response.setHeader("Content-Type", "image/png").end(png);
      }
    };
    const started = performance.now();
    await read();
    expect(performance.now() - started).toBeLessThan(2500);
    expect(peak).toBe(8);
    expect(warning).toHaveBeenCalledTimes(slowCount);
    const articles = JSON.parse(await snapshot());
    expect(articles).toHaveLength(slowCount + 2);
    expect(
      articles
        .filter((item: { cover: unknown }) => item.cover)
        .map((item: { slug: string }) => item.slug)
    ).toEqual(["example-16", "example-17"]);
  });
});
