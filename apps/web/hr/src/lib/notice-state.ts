export interface NoticeDraft {
  message: string;
  /** `department:<id>` or `role:<key>`, or empty. */
  target: string;
  title: string;
}

export type NoticeState =
  /** Writing. `error` says why the last step did not go through. */
  | { step: "write"; draft: NoticeDraft; error: string }
  /** Checked, waiting for "Send notice". */
  | {
      step: "confirm";
      draft: NoticeDraft;
      targetName: string;
      recipients: number;
    }
  | { step: "sent"; targetName: string; recipients: number };

export const NOTICE_EMPTY: NoticeDraft = {
  target: "",
  title: "",
  message: "",
};

export const NOTICE_START: NoticeState = {
  step: "write",
  draft: NOTICE_EMPTY,
  error: "",
};

export const NOTICE_TITLE_MAX = 120;
export const NOTICE_MESSAGE_MAX = 1000;

export function peopleLabel(count: number): string {
  return count === 1 ? "1 person" : `${count} people`;
}
