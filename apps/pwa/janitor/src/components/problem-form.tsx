"use client";

import type {
  CleanerArea,
  CleanerProblemPropertiesCategoryEnum,
} from "@barrelsgd/api-client";
import { useRef, useState } from "react";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/components/buttons";
import { PhotoPicker } from "@/components/photo-picker";
import { MAX_PHOTOS_PER_RECORD } from "@/lib/photo-store";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";

/** The seven kinds of problem, in the words a cleaner uses. */
export const CATEGORIES: readonly {
  readonly id: CleanerProblemPropertiesCategoryEnum;
  readonly label: string;
}[] = [
  { id: "spill", label: "Spill or mess" },
  { id: "broken_fixture", label: "Something broken" },
  { id: "supplies_empty", label: "Supplies empty" },
  { id: "odour", label: "Bad smell" },
  { id: "pests", label: "Pests" },
  { id: "safety_hazard", label: "Safety hazard" },
  { id: "other", label: "Something else" },
];

const MAX_DESCRIPTION = 1000;
const FIELD =
  "border-pwa-rule bg-pwa-background min-h-14 w-full rounded-xl border-2 px-4 text-base";

/** Tell a supervisor about a problem in one of today's areas, with up to 5 photos when they are set up. */
export function ProblemForm(props: {
  readonly areas: readonly CleanerArea[];
  readonly onCancel: () => void;
  /** Photos can be added (the company's photo proof is set up). */
  readonly photosEnabled?: boolean;
  readonly onSend: (
    report: {
      areaId: number;
      category: CleanerProblemPropertiesCategoryEnum;
      description: string;
    },
    photos: readonly File[]
  ) => Promise<Problem | null>;
}) {
  const [areaId, setAreaId] = useState<string>(
    props.areas.length === 1 ? String(props.areas[0]?.id) : ""
  );
  const [category, setCategory] = useState<string>("");
  const [description, setDescription] = useState("");
  const [problem, setProblem] = useState<Problem | null>(null);
  const [sending, setSending] = useState(false);
  const [photos, setPhotos] = useState<readonly File[]>([]);
  const inFlight = useRef(false);

  const text = description.trim();
  const ready = areaId !== "" && category !== "" && text.length > 0;

  async function send() {
    const chosen = CATEGORIES.find((item) => item.id === category);
    if (!(ready && chosen) || inFlight.current) {
      return;
    }
    inFlight.current = true;
    setSending(true);
    setProblem(null);
    const failure = await props.onSend(
      {
        areaId: Number(areaId),
        category: chosen.id,
        description: text,
      },
      photos
    );
    inFlight.current = false;
    setSending(false);
    setProblem(failure);
  }

  return (
    <form
      aria-labelledby="problem-title"
      className="bg-pwa-surface flex flex-col gap-4 rounded-xl p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <h3 className="text-lg font-semibold" id="problem-title">
        Report a problem
      </h3>
      <label className="flex flex-col gap-1 text-lg">
        Area
        <select
          className={FIELD}
          onChange={(event) => setAreaId(event.target.value)}
          value={areaId}
        >
          <option value="">Choose the area</option>
          {props.areas.map((area) => (
            <option key={area.id} value={area.id}>
              {area.name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-lg">
        What kind of problem
        <select
          className={FIELD}
          onChange={(event) => setCategory(event.target.value)}
          value={category}
        >
          <option value="">Choose one</option>
          {CATEGORIES.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-lg">
        What is wrong
        <textarea
          className={`${FIELD} min-h-32 py-3`}
          maxLength={MAX_DESCRIPTION}
          onChange={(event) => setDescription(event.target.value)}
          value={description}
        />
      </label>
      {props.photosEnabled ? (
        <div className="flex flex-col gap-2">
          <PhotoPicker
            label="Add a photo"
            onPhoto={(file) => {
              if (photos.length >= MAX_PHOTOS_PER_RECORD) {
                return Promise.resolve("A report can have at most 5 photos.");
              }
              setPhotos([...photos, file]);
              return Promise.resolve(null);
            }}
          />
          {photos.length > 0 ? (
            <p className="text-base" role="status">
              {photos.length === 1
                ? "1 photo will be sent with this report."
                : `${photos.length} photos will be sent with this report.`}
            </p>
          ) : null}
          {photos.length > 0 ? (
            <button
              className={SECONDARY_BUTTON}
              onClick={() => setPhotos([])}
              type="button"
            >
              Remove the photos
            </button>
          ) : null}
        </div>
      ) : (
        <p className="text-pwa-muted text-base">
          Describe the problem in words.
        </p>
      )}
      {problem ? (
        <p className="text-pwa-bad text-lg" role="alert">
          {problemMessage(problem)}
        </p>
      ) : null}
      <button
        className={PRIMARY_BUTTON}
        disabled={!ready || sending}
        type="submit"
      >
        {sending ? "Sending…" : "Send report"}
      </button>
      <button
        className={SECONDARY_BUTTON}
        onClick={props.onCancel}
        type="button"
      >
        Cancel
      </button>
    </form>
  );
}
