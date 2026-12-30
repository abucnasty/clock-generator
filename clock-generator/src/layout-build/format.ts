/**
 * The format of a build that is saved as its blueprint and what the user added (docs/maintainer/layout-build-format.md): the
 * root key `format`, written first. A build saved as its rows is a configuration, with a format of its own
 * (config/format.ts). This file loads nothing, so the site's main thread can ask it (light/index.ts).
 */
export const LAYOUT_BUILD_FORMAT = 3;

/** Why a build is not read: of a format before this one (`old`), or of a newer version (`newer`) */
export type LayoutBuildFormatProblem = "old" | "newer";

/** Null when `value` is a build of this format; else why it is not read. Only a whole number counts. */
export function layoutBuildFormatProblem(value: unknown): LayoutBuildFormatProblem | null {
    const format = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>).format : undefined;
    if (typeof format !== "number" || !Number.isInteger(format) || format < LAYOUT_BUILD_FORMAT) return "old";
    return format === LAYOUT_BUILD_FORMAT ? null : "newer";
}

/** The one sentence for a build that is not read for its format */
export function layoutBuildFormatMessage(problem: LayoutBuildFormatProblem): string {
    return problem === "old"
        ? "This is not a build that is saved as a blueprint and what the user added."
        : "This build was made by a newer version of the clock generator: update the clock generator to open it.";
}
