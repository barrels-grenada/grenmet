/** A multiple-choice question with one right answer. */
export interface Question {
  readonly correctOptionId: string;
  readonly explanation: string;
  readonly hint: string;
  readonly id: string;
  readonly options: readonly { readonly id: string; readonly label: string }[];
  readonly prompt: string;
}

/** One lesson: three ideas, one worked example, then a short set of questions. */
export interface Lesson {
  readonly description: string;
  readonly example: {
    readonly answer: string;
    readonly prompt: string;
    readonly steps: readonly string[];
  };
  readonly keyIdeas: readonly {
    readonly body: string;
    readonly title: string;
  }[];
  readonly minutes: number;
  readonly number: number;
  readonly objective: string;
  readonly questions: readonly Question[];
  readonly shortTitle: string;
  readonly slug: string;
  /** The part of the subject this lesson belongs to. */
  readonly strand: string;
  readonly title: string;
  readonly topics: readonly string[];
}

/** The exam-subject courses share one lesson player and differ in words. */
export interface Course {
  readonly id: "math-lab" | "civic-quest" | "it-lab";
  readonly lead: string;
  readonly lessons: readonly Lesson[];
  readonly name: string;
  /** Said under the course title, such as that a teacher has not read it yet. */
  readonly notice?: string;
  readonly subject: string;
  readonly summary: string;
  readonly words: {
    readonly answer: string;
    readonly example: string;
    readonly openExample: string;
    readonly practice: string;
    /** What one lesson is called: "Section" or "Mission". */
    readonly unit: string;
  };
}
