"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import Image from "next/image";
import type { ChangeEvent, PointerEvent } from "react";
import { useEffect, useId, useRef, useState } from "react";
import {
  deleteSignatureAction,
  saveSignatureAction,
} from "@/app/[orgSlug]/me/signature/actions";
import { AccountForm } from "@/components/account-form";
import { CheckboxField, SetupMessage } from "@/components/setup-field";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { SIGNATURE_MAX_BYTES, signatureProblem } from "@/lib/signature-image";
import { useKeptForm } from "@/lib/use-kept-form";

const PEN_WIDTH = 3;

/** Where the pointer is, in the pixels of the drawing. */
function point(event: PointerEvent<HTMLCanvasElement>): [number, number] {
  const surface = event.currentTarget;
  const bounds = surface.getBoundingClientRect();
  return [
    ((event.clientX - bounds.left) * surface.width) / bounds.width,
    ((event.clientY - bounds.top) * surface.height) / bounds.height,
  ];
}

/**
 * Draw a signature with a finger, pen or mouse, or choose a picture of one. `deleted`:
 * nothing is saved any more, so an earlier "Signature saved." goes.
 */
export function SaveSignatureForm({
  deleted = false,
  orgSlug,
  version,
}: {
  deleted?: boolean;
  orgSlug: string;
  /** The saved signature that the page shows, or null. */
  version: string | null;
}) {
  const id = useId();
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  // The picture that will be saved: the drawing, or the chosen file.
  const [image, setImage] = useState("");
  const [chosen, setChosen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { form, pending, state } = useKeptForm<SetupFormState>(
    saveSignatureAction.bind(null, orgSlug),
    SETUP_FORM_IDLE
  );

  function wipe() {
    const surface = canvas.current;
    surface?.getContext("2d")?.clearRect(0, 0, surface.width, surface.height);
  }

  function clear() {
    wipe();
    setImage("");
    setChosen(false);
    setProblem(null);
    form.ref.current?.reset();
  }

  useEffect(() => {
    if (state.status === "done") {
      const surface = canvas.current;
      surface?.getContext("2d")?.clearRect(0, 0, surface.width, surface.height);
      setImage("");
      setChosen(false);
    }
  }, [state]);

  function start(event: PointerEvent<HTMLCanvasElement>) {
    const context = event.currentTarget.getContext("2d");
    if (!context || pending || chosen) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    drawing.current = true;
    setProblem(null);
    context.beginPath();
    context.moveTo(...point(event));
    context.lineWidth = PEN_WIDTH;
    context.lineCap = "round";
    context.strokeStyle = "black";
  }

  function move(event: PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) {
      return;
    }
    const context = event.currentTarget.getContext("2d");
    context?.lineTo(...point(event));
    context?.stroke();
  }

  function stop(event: PointerEvent<HTMLCanvasElement>) {
    if (drawing.current) {
      drawing.current = false;
      setImage(event.currentTarget.toDataURL("image/png"));
    }
  }

  function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    if (file.type !== "image/png" || file.size > SIGNATURE_MAX_BYTES) {
      // Nothing is left to save, not an earlier picture either.
      clear();
      setProblem("Choose a PNG picture under 250 KB. Nothing is chosen now.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        wipe();
        setProblem(signatureProblem(reader.result));
        setImage(reader.result);
        setChosen(true);
      }
    };
    reader.onerror = () => setProblem("We could not read this picture.");
    reader.readAsDataURL(file);
  }

  return (
    <AccountForm {...form} className="grid max-w-xl gap-4" state={state}>
      <input name="image" type="hidden" value={image} />
      <input name="shown_version" type="hidden" value={version ?? ""} />
      <div className="grid gap-2">
        <p className="text-sm" id={`${id}-draw`}>
          Draw your signature in the box, or choose a picture of it below.
        </p>
        <canvas
          aria-describedby={`${id}-draw`}
          aria-label="Draw your signature"
          className="aspect-[10/3] w-full touch-none rounded-md border bg-white"
          height={240}
          onPointerCancel={stop}
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={stop}
          ref={canvas}
          role="img"
          width={800}
        />
      </div>
      <label className="grid gap-2" htmlFor={`${id}-file`}>
        Picture of your signature (PNG, under 250 KB)
        <Input
          accept="image/png"
          className="min-h-11"
          id={`${id}-file`}
          // Read by the action when scripts are off and nothing filled in `image`.
          name="file"
          onChange={choose}
          type="file"
        />
      </label>
      {chosen && image ? (
        <Image
          alt="The picture you chose"
          className="rounded-md border bg-white object-contain"
          height={90}
          src={image}
          unoptimized
          width={240}
        />
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-11" type="submit">
          {pending ? "Saving…" : "Save signature"}
        </Button>
        <Button
          className="min-h-11"
          onClick={clear}
          type="button"
          variant="outline"
        >
          Clear
        </Button>
      </div>
      {problem ? <p role="alert">{problem}</p> : null}
      {problem || (deleted && state.status === "done") ? null : (
        <SetupMessage state={state} />
      )}
    </AccountForm>
  );
}

/** Deletes the saved signature. It stays mounted, so that its answer is still there afterwards. */
export function DeleteSignatureForm({
  orgSlug,
  version,
}: {
  orgSlug: string;
  /** The saved signature that the page shows, or null. */
  version: string | null;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm<SetupFormState>(
    deleteSignatureAction.bind(null, orgSlug),
    SETUP_FORM_IDLE
  );
  if (!version) {
    return state.status === "done" ? <SetupMessage state={state} /> : null;
  }
  return (
    <AccountForm {...form} className="grid max-w-xl gap-3" state={state}>
      <input name="shown_version" type="hidden" value={version} />
      <CheckboxField id={`${id}-sure`} name="sure">
        Yes, delete my saved signature
      </CheckboxField>
      <div>
        <Button className="min-h-11" type="submit" variant="destructive">
          {pending ? "Deleting…" : "Delete saved signature"}
        </Button>
      </div>
      {state.status === "error" ? <SetupMessage state={state} /> : null}
    </AccountForm>
  );
}
