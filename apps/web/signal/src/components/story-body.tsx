import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { components, MdxContent } from "@/components/mdx-content";
import type { StoryText } from "@/lib/content";

const PHONE = /^tel:/iu;

/** The renderer's safe addresses, and phone numbers, which the CMS also allows. */
const linkAddress = (url: string) =>
  PHONE.test(url) ? url : defaultUrlTransform(url);

/**
 * A story's or brief's text, from either source. The CMS's is typed by writers,
 * so it is read as Markdown only: HTML is not run and nothing is compiled as MDX.
 * Pictures inside the text are not copied into the site, so none are shown.
 */
export function StoryBody({ text }: { text: StoryText }) {
  if (text.markdown === undefined) return <MdxContent code={text.body} />;
  return (
    <ReactMarkdown
      components={components}
      disallowedElements={["img"]}
      remarkPlugins={[remarkGfm]}
      urlTransform={linkAddress}
    >
      {text.markdown}
    </ReactMarkdown>
  );
}
