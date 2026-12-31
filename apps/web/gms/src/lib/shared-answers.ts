/** One answer that visitors share, and the moment (epoch ms) it stops being shared. */
export interface SharedAnswer {
  answer: Promise<unknown>;
  /** Set when it was not a good answer, for example "not found". */
  failed?: boolean;
  until: number;
}

/** The answers of `sharedRead`, apart from it so that tests can empty the store. */
export const sharedAnswers = new Map<string, SharedAnswer>();
