import { entityLabel, type LabelKind } from "../../common/entity-label";
import type { Config } from "../../config";
import { ConfigValidationError } from "../../config/errors";
import { UnknownRecipeError } from "../../config/unknown-recipe";

/** An entity's key (`EntityId.id`), a lane's with it, and the kind or "chest" that a sentence says before it anyway */
const ENTITY_KEY = /(^|[.!?] |)(?:\b(machine|inserter|drill|belt|chest) )?\b(machine|inserter|drill|belt|chest):(\d+)\b(?:\/lane:([12]))?/gi;

/**
 * `text` with each entity named as the page names it, and not by its key: "machine 1" for "machine:1" and for "machine
 * machine:1", "car 14" for the "chest:14" that is a car in `chests`, "belt 3, lane 1" for "belt:3/lane:1"
 */
export function withEntityNames(text: string, chests: Config["chests"]): string {
    return text.replace(ENTITY_KEY, (_key, start: string, before: string | undefined, kind: LabelKind, id: string, lane: string | undefined, at: number) => {
        const label = entityLabel(kind, Number(id), kind === "chest" ? chests?.find(it => it.id === Number(id))?.type : undefined);
        const other = before !== undefined && before.toLowerCase() !== kind ? `${before} ` : "";
        const name = start === "" && at > 0 || other !== "" ? label.charAt(0).toLowerCase() + label.slice(1) : label;
        return `${start}${other}${name}${lane === undefined ? "" : `, lane ${lane}`}`;
    });
}

/**
 * `error` itself, its text with each entity named as the page names it: for where a refusal leaves Check or Generate, as
 * code inside reads the text. A refusal of reading the config keeps its text: it has no key, and quotes the config's names
 */
export function errorWithEntityNames(error: unknown, chests: Config["chests"]): unknown {
    if (error instanceof ConfigValidationError || error instanceof UnknownRecipeError) return error;
    if (error instanceof Error) error.message = withEntityNames(error.message, chests);
    return error;
}
