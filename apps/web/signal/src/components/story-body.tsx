import { MdxContent } from "@/components/mdx-content";
import type { StoryText } from "@/lib/content";

/** A story's or brief's text, from either source. */
export function StoryBody({ text }: { text: StoryText }) {
  if (text.markdown === undefined) return <MdxContent code={text.body} />;
  // Stand-in until the CMS is switched on: the text as written, never as markup.
  return <p className="whitespace-pre-line">{text.markdown}</p>;
}
