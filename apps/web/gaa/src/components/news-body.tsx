import Image from "next/image";
import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { components, MdxContent, Prose } from "@/components/mdx-content";
import type { Article } from "@/lib/content";

const ALLOWED = /^(?:https?:\/\/|mailto:|\/(?![/\\]|%2f|%5c)|#)/iu;
const BASE = "https://base.invalid";
// Characters a browser may silently strip or read differently.
const CONTROL = /[\\\s\p{Cc}]|%(?:0[0-9a-f]|1[0-9a-f]|7f)/iu;

function linkAddress(href: string) {
  if (!ALLOWED.test(href) || CONTROL.test(href) || !URL.canParse(href, BASE))
    return;
  const { username, password } = new URL(href, BASE);
  return username || password ? undefined : href;
}

const markdownComponents: Components = {
  ...components,
  a: ({ children, href, title }) =>
    href ? (
      <a href={href} title={title}>
        {children}
      </a>
    ) : (
      children
    ),
  code: ({ children, className }) => (
    <code className={className} style={{ color: "inherit" }}>
      {children}
    </code>
  ),
};

export function NewsBody({ article }: { readonly article: Article }) {
  if (!("markdown" in article)) return <MdxContent code={article.body} />;
  const { cover, markdown } = article;
  return (
    <>
      {cover ? (
        <figure className="mb-4 max-w-[70ch]">
          <Image
            alt={cover.alt}
            className="rounded-xl"
            height={cover.height}
            src={cover.src}
            width={cover.width}
          />
          <figcaption className="text-gaa-muted mt-2 text-sm">
            {cover.credit}
          </figcaption>
        </figure>
      ) : null}
      <Prose>
        <ReactMarkdown
          components={markdownComponents}
          disallowedElements={["img"]}
          remarkPlugins={[remarkGfm]}
          urlTransform={linkAddress}
        >
          {markdown}
        </ReactMarkdown>
      </Prose>
    </>
  );
}
