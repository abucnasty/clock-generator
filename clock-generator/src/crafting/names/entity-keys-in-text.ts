import { entityLabel, type LabelKind } from "../../common/entity-label";
import type { Config } from "../../config";

/** An entity's key (`EntityId.id`), a lane's with it, and the kind or "chest" that a sentence says before it anyway; not the end of a longer name ("mod-belt:3") */
const ENTITY_KEY = /(^|[.!?] |)(?:\b(machine|inserter|drill|belt|chest) )?(?<![\w-])(machine|inserter|drill|belt|chest):(\d+)\b(?:\/lane:([12]))?/gi;

/** The names of items, recipes and prototypes in `build` that read like an entity's key: a mod may have a "belt:03" */
function namesLikeKeys(build: Config): Set<string> {
    const names = new Set<string>();
    JSON.stringify(build, (field: string, value: unknown) => {
        if ((field === "name" || field === "prototype") && typeof value === "string" && value.search(ENTITY_KEY) >= 0) names.add(value);
        return value;
    });
    return names;
}

/**
 * `text` with each entity named as the page names it, and not by its key: "machine 1" for "machine:1" and for "machine
 * machine:1", "car 14" for the "chest:14" that is a car in `build`, "belt 3, lane 1" for "belt:3/lane:1". A name that
 * `build` gives an item, a recipe or a prototype stays as it is.
 */
export function withEntityNames(text: string, build: Config): string {
    if (text.search(ENTITY_KEY) < 0) return text;
    const names = [...namesLikeKeys(build)];
    return text.replace(ENTITY_KEY, (key, start: string, before: string | undefined, kind_text: string, id: string, lane: string | undefined, at: number) => {
        const last = at + key.length - 1;
        const isPartOf = (name: string) => { const from = text.lastIndexOf(name, last); return from >= 0 && from + name.length > last; };
        if (names.some(isPartOf)) return key;
        const kind = kind_text.toLowerCase() as LabelKind;
        const label = entityLabel(kind, Number(id), kind === "chest" ? build.chests?.find(it => it.id === Number(id))?.type : undefined);
        const other = before !== undefined && before.toLowerCase() !== kind ? `${before} ` : "";
        const name = start === "" && at > 0 || other !== "" ? label.charAt(0).toLowerCase() + label.slice(1) : label;
        return `${start}${other}${name}${lane === undefined ? "" : `, lane ${lane}`}`;
    });
}

/** `error` itself, its text with each entity named as the page names it: for where a refusal leaves Check or Generate, as code inside reads the text */
export function errorWithEntityNames(error: unknown, build: Config): unknown {
    if (error instanceof Error) error.message = withEntityNames(error.message, build);
    return error;
}
