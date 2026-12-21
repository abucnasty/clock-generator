import type { ImportInputs } from 'clock-generator/browser';

type Answers = ImportInputs['answers'];

/** The answers without `key`: the import's own default or assumption applies again */
export function withoutAnswer(answers: Answers, key: string): Answers {
    return Object.fromEntries(Object.entries(answers).filter(([name]) => name !== key));
}

/** The answers without the given keys: each question that no longer applies falls back to its default */
export const withoutAnswers = (answers: Answers, keys: readonly string[]): Answers => keys.reduce(withoutAnswer, answers);

/**
 * The answers without those of a cut lane's export or supply: a shared boundary can carry a different item in the next
 * selection or product, so those answers never carry over to it. Every other answer stays, quality included.
 */
export function withoutBoundaryAnswers(answers: Answers): Answers {
    return Object.fromEntries(Object.entries(answers).filter(([key]) => !/^lane-(export|supply):/.test(key)));
}
