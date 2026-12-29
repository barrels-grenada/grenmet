/** An airport's code on a small green road sign. */
export function AirportCode({ code }: { readonly code: string }) {
  return (
    <span className="bg-gaa-green ring-gaa-green inline-flex w-fit rounded-[10px] border-[3px] border-white px-4 pt-2 pb-1 text-3xl leading-none font-black tracking-[-0.03em] text-white ring-2">
      {code}
    </span>
  );
}
