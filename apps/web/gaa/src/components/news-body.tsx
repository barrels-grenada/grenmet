import Image from "next/image";
import type { ReactNode } from "react";
import { createElement } from "react";
import { MdxContent, Prose } from "@/components/mdx-content";
import type { Article, MarkdownNode } from "@/lib/content";

function markdownElement(node: MarkdownNode, key: number): ReactNode {
  if (typeof node === "string") return node;
  return createElement(
    node.tag,
    {
      ...node.props,
      key,
      ...(node.tag === "code" ? { style: { color: "inherit" } } : {}),
    },
    ...node.children.map(markdownElement)
  );
}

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
      <Prose>{markdown.map(markdownElement)}</Prose>
    </>
  );
}
