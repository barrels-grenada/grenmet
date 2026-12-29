import { MDXContent } from "@content-collections/mdx/react";

const components = {
  a: (props: React.ComponentProps<"a">) => (
    <a
      className="text-gaa-green hover:text-gaa-ink font-bold underline underline-offset-4"
      {...props}
    />
  ),
};

export function MdxContent({ code }: { code: string }) {
  return <MDXContent code={code} components={components} />;
}
