"use client";

import type {
  CleanerArea,
  CleanerProblemPropertiesCategoryEnum,
} from "@barrelsgd/api-client";
import { useRef, useState } from "react";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/components/buttons";
import { ForwardIcon, TickIcon } from "@/components/icons";
import { PhotoPicker } from "@/components/photo-picker";
import { BackButton, Foot, ScreenTitle } from "@/components/screen-parts";
import { MAX_PHOTOS_PER_RECORD } from "@/lib/photo-store";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import { CATEGORIES, wordsOf } from "@/lib/reports";

const MAX_DESCRIPTION = 1000;

export interface NewReport {
  readonly areaId: number;
  readonly category: CleanerProblemPropertiesCategoryEnum;
  readonly description: string;
}

/** Which area, asked only when no scan has said it. */
export function AreaChoice(props: {
  readonly areas: readonly CleanerArea[];
  readonly backTo: string;
  readonly onBack: () => void;
  readonly onChoose: (area: CleanerArea) => void;
}) {
  return (
    <section
      aria-labelledby="choice-title"
      className="flex flex-1 flex-col gap-5 pb-6"
    >
      <BackButton onBack={props.onBack} to={props.backTo} />
      <ScreenTitle id="choice-title">Where is it?</ScreenTitle>
      <ul>
        {props.areas.map((area) => (
          <li className="border-pwa-rule border-t last:border-b" key={area.id}>
            <button
              className="flex min-h-16 w-full items-center gap-3 py-3 text-left text-lg font-bold active:opacity-80"
              onClick={() => props.onChoose(area)}
              type="button"
            >
              <span className="min-w-0 flex-1 break-words">{area.name}</span>
              <ForwardIcon />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Tell a supervisor what is wrong in one area: a kind, and a photo or words if wanted. */
export function ProblemForm(props: {
  readonly area: { readonly id: number; readonly name: string };
  readonly backTo: string;
  readonly onBack: () => void;
  /** `key` stays the same for every try of this report, so it is filed once. */
  readonly onSend: (
    report: NewReport,
    photos: readonly File[],
    key: string
  ) => Promise<Problem | null>;
  /** Photos can be added (the company's photo proof is set up). */
  readonly photosEnabled: boolean;
}) {
  const [category, setCategory] =
    useState<CleanerProblemPropertiesCategoryEnum | null>(null);
  const [description, setDescription] = useState("");
  const [problem, setProblem] = useState<Problem | null>(null);
  const [unchosen, setUnchosen] = useState(false);
  const [sending, setSending] = useState(false);
  const [photos, setPhotos] = useState<readonly File[]>([]);
  const inFlight = useRef(false);
  const key = useRef<string | null>(null);
  const firstKind = useRef<HTMLInputElement>(null);

  async function send() {
    if (inFlight.current) {
      return;
    }
    if (category === null) {
      setUnchosen(true);
      firstKind.current?.focus();
      return;
    }
    inFlight.current = true;
    setSending(true);
    setProblem(null);
    key.current ??= crypto.randomUUID();
    const failure = await props.onSend(
      {
        areaId: props.area.id,
        category,
        description: wordsOf(category, description),
      },
      photos,
      key.current
    );
    inFlight.current = false;
    setSending(false);
    setProblem(failure);
  }

  return (
    <form
      aria-labelledby="problem-title"
      className="flex flex-1 flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <BackButton onBack={props.onBack} to={props.backTo} />
      <div>
        <ScreenTitle id="problem-title">What is wrong?</ScreenTitle>
        <p className="text-pwa-muted text-lg break-words">
          In {props.area.name}
        </p>
      </div>
      <fieldset
        aria-describedby={unchosen ? "kind-missing" : undefined}
        className="grid min-w-0 grid-cols-2 gap-2.5"
      >
        <legend className="sr-only">Kind of problem</legend>
        {CATEGORIES.map((item, index) => (
          <label
            className="border-pwa-muted has-checked:border-pwa-text has-checked:bg-pwa-text has-checked:text-pwa-background has-focus-visible:outline-pwa-accent relative flex min-h-16 cursor-pointer items-center justify-between gap-1 rounded-xl border-2 px-3 py-2 text-lg leading-tight font-semibold select-none active:opacity-80 has-focus-visible:outline-3 has-focus-visible:outline-offset-3"
            key={item.id}
          >
            <input
              checked={category === item.id}
              className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0"
              name="kind"
              onChange={() => {
                setCategory(item.id);
                setUnchosen(false);
              }}
              ref={index === 0 ? firstKind : undefined}
              type="radio"
              value={item.id}
            />
            <span className="min-w-0">{item.label}</span>
            {category === item.id ? <TickIcon /> : null}
          </label>
        ))}
      </fieldset>
      {props.photosEnabled ? (
        <div className="flex flex-col gap-3">
          <PhotoPicker
            label="Take a photo"
            onPhoto={(file) => {
              if (photos.length >= MAX_PHOTOS_PER_RECORD) {
                return Promise.resolve("A report can have at most 5 photos.");
              }
              setPhotos([...photos, file]);
              return Promise.resolve(null);
            }}
          />
          {photos.length > 0 ? (
            <>
              <p
                className="flex items-center gap-2 text-base font-semibold"
                role="status"
              >
                <TickIcon />
                {photos.length === 1
                  ? "1 photo goes with this report"
                  : `${photos.length} photos go with this report`}
              </p>
              <button
                className={SECONDARY_BUTTON}
                onClick={() => setPhotos([])}
                type="button"
              >
                Remove the photos
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      <label className="mb-5 flex flex-col gap-1.5 text-lg font-semibold">
        In your words (only if you want)
        <textarea
          className="border-pwa-muted bg-pwa-background min-h-20 w-full rounded-xl border-2 px-3.5 py-3 text-lg font-medium"
          maxLength={MAX_DESCRIPTION}
          onChange={(event) => setDescription(event.target.value)}
          rows={2}
          value={description}
        />
      </label>
      <Foot>
        {unchosen ? (
          <p
            className="text-pwa-bad text-lg font-semibold"
            id="kind-missing"
            role="alert"
          >
            Choose what is wrong first.
          </p>
        ) : null}
        {problem ? (
          <p className="text-pwa-bad text-lg font-semibold" role="alert">
            {problemMessage(problem)}
          </p>
        ) : null}
        <button
          className={`${PRIMARY_BUTTON} min-h-19 text-2xl`}
          disabled={sending}
          type="submit"
        >
          {sending ? "Sending…" : "Send"}
        </button>
      </Foot>
    </form>
  );
}
