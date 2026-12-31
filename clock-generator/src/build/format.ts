import { configFormatMessage, type FileFormatProblem } from "../config/format";

/**
 * The format of a build that is saved as one record for each placed entity: the root key `format`, written first, as a text
 * of two whole numbers. A build without one of the newest optional fields means the same as before, so a new optional field
 * raises the second number, and every other change raises the first one. A writer writes the newest format that it knows.
 */
export const BUILD_FORMAT = "3.0";

/**
 * What the `format` of saved data says about it:
 * - open: a build of records that this version reads
 * - configuration: a build saved as its rows, which has a reader of its own (config/format.ts)
 * - refused: no version of this reader opens it, with one sentence for the user. A `draft` is a build of a preview of the Layout view
 */
export type BuildFormat =
    | { kind: "open" }
    | { kind: "configuration" }
    | { kind: "refused"; problem: "old" | "newer" | "draft" | "wrong"; reason: string };

/** Only drafts have the number: a build of records has a text */
const DRAFT_FORMAT = 3;
const CONFIGURATION_FORMAT = 2;

const DRAFT_MESSAGE = "This build is a draft from a preview of the Layout view, and this version does not open drafts. Paste its blueprint again, or place its entities again.";

/** The two numbers of a format's text; undefined for any other text, also for one with a leading zero */
function numbersOf(text: string): [number, number] | undefined {
    const parts = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(text);
    return parts === null ? undefined : [Number(parts[1]), Number(parts[2])];
}

function textFormatOf(text: string, known: string): BuildFormat {
    const [stated, newest] = [numbersOf(text), numbersOf(known)!];
    if (stated === undefined || stated[0] < newest[0]) return { kind: "refused", problem: "wrong", reason: configFormatMessage("wrong") };
    // as numbers, since 3.10 comes after 3.9
    if (stated[0] === newest[0] && stated[1] <= newest[1]) return { kind: "open" };
    return { kind: "refused", problem: "newer",
        reason: `This build has format ${text}, and this version of the clock generator opens formats up to ${known}: update the clock generator to open it.` };
}

/** The one decision on the format of saved data, for the page, the command line and the reader. `known` is the newest format that the reader opens. */
export function buildFormatOf(value: unknown, known: string = BUILD_FORMAT): BuildFormat {
    const format = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>).format : undefined;
    if (typeof format === "string") return textFormatOf(format, known);
    if (format === CONFIGURATION_FORMAT) return { kind: "configuration" };
    if (format === DRAFT_FORMAT) return { kind: "refused", problem: "draft", reason: DRAFT_MESSAGE };
    const problem = typeof format === "number" && format > DRAFT_FORMAT ? "newer" : "old";
    return { kind: "refused", problem, reason: configFormatMessage(problem) };
}

/** Why the command line does not read a file with this JSON, or null for a configuration. It reads no build of the Layout view, whatever its version. */
export function fileFormatProblem(value: unknown): FileFormatProblem | null {
    const format = buildFormatOf(value);
    if (format.kind === "configuration") return null;
    if (format.kind === "open" || format.problem === "draft") return "layout";
    const is_text = typeof (value as { format?: unknown } | null)?.format === "string";
    return format.problem === "newer" && is_text ? "layout" : format.problem;
}
