import { MDXContent } from "@content-collections/mdx/react";

export const components = {
  // `node` is the Markdown renderer's own, not an attribute of the link.
  a: ({
    node: _node,
    ...props
  }: React.ComponentProps<"a"> & { node?: unknown }) =>
    // An address that was refused arrives empty: the words stay, as words.
    props.href === "" ? (
      props.children
    ) : (
      <a
        className="text-signal-green hover:text-signal-green-dark underline underline-offset-2"
        {...props}
      />
    ),
};

export function MdxContent({ code }: { code: string }) {
  return <MDXContent code={code} components={components} />;
}
