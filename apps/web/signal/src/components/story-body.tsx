import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { components, MdxContent } from "@/components/mdx-content";
import type { StoryText } from "@/lib/content";

/** The addresses the CMS makes links of: web, mail, phone, this site, this page. */
const ALLOWED = /^(?:https?:\/\/|mailto:|tel:|\/(?![/\\])|#)/iu;

/**
 * A link with a name or password written in it is not made a link. An address
 * typed as plain text still shows as it was typed. Keep in step with
 * apps/web/cms/src/lib/web-address.ts.
 */
const carriesSignIn = (url: string) => {
  // The base only lets a path be read; it has no sign-in.
  const base = "https://base.invalid";
  if (!URL.canParse(url, base)) return true;
  const { username, password } = new URL(url, base);
  return Boolean(username || password);
};

const linkAddress = (url: string) =>
  ALLOWED.test(url) && !carriesSignIn(url) ? url : "";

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
