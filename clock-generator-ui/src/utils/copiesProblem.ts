import { copiesValueIssue } from 'clock-generator/light';

export const COPIES_POSITIVE_PROBLEM = 'Set Copies to more than 0.';

/** The engine's Copies value rule (`copiesValueIssue`) in the words of the field, first problem and target-limit guard. */
export function copiesProblem(copies: number): string | null {
    const issue = copiesValueIssue(copies);
    if (issue === 'not-positive') return COPIES_POSITIVE_PROBLEM;
    return issue === 'not-short-decimal' ? 'Use a whole number or a short decimal for Copies, such as 0.5 or 2.25.' : null;
}
