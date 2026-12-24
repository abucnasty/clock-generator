import { decodeBlueprint } from "../import/decode";
import { changeEntityRows, withoutEntityNumber } from "./pasted-build";

/** Unpacking a kept blueprint stops past this many bytes: about 24 times the largest blueprint of the repository (166,868) */
export const MAX_PASTED_BLUEPRINT_BYTES = 4_000_000;

/** `pasted_build` as the configuration holds it; undefined when its string is no blueprint that can be read */
function readPastedBuild(value: unknown): { blueprint: string; changed?: true } | undefined {
    if (typeof value !== "object" || value === null) return undefined;
    const { blueprint, changed } = value as { blueprint?: unknown; changed?: unknown };
    if (typeof blueprint !== "string" || decodeBlueprint(blueprint, MAX_PASTED_BLUEPRINT_BYTES).kind !== "blueprint") return undefined;
    return { blueprint, ...(changed === true && { changed }) };
}

/**
 * A configuration as anyone can write it, without a pasted blueprint that cannot be read and without the entity numbers
 * that are none. The schema reads through it, and so does a page's draft that the schema refuses.
 */
export function withReadablePastedBuild(config: unknown): unknown {
    if (typeof config !== "object" || config === null || Array.isArray(config)) return config;
    const read = changeEntityRows(config, row =>
        Number.isSafeInteger(row.entity_number) && (row.entity_number as number) > 0 ? row : withoutEntityNumber(row));
    if (!("pasted_build" in read)) return read;
    const { pasted_build, ...rest } = read;
    const pasted = readPastedBuild(pasted_build);
    return pasted === undefined ? rest : { ...rest, pasted_build: pasted };
}
