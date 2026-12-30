import { z } from "zod";
import { value } from "../record/fields";
import { recordKind, type RecordOfKind } from "../record/kind";

const COMBINATORS: ReadonlySet<unknown> = new Set(["arithmetic-combinator", "decider-combinator", "constant-combinator", "selector-combinator"]);

/** Combinators are circuits, and a build is saved without its circuits */
export const isCombinator = (prototype: unknown): boolean => COMBINATORS.has(prototype);

/**
 * Every entity that is of no other kind: poles, rails, lamps, locomotives, and all that the game data does not have, such as
 * an entity of a mod. All its settings stay in `blueprint_rest`, its requested items included.
 */
export const OTHER = recordKind({
    kind: "other",
    types: [],
    blueprint: { orientation: value(z.number()) },
    stated: {},
}, ({ entity_number, prototype }) => isCombinator(prototype)
    ? { path: ["prototype"], reason: `Entity ${entity_number} is a combinator, and a build is saved without its circuits.` }
    : undefined);
export type OtherRecord = RecordOfKind<typeof OTHER>;
