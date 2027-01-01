/** Why an edit is not made */
import type { EditRefusal, EditRefusalCode } from "./types";

const REASONS: Record<EditRefusalCode, string> = {
    occupied: "Something else stands there.",
    "off-grid": "That is not on the tiles of the grid.",
    "bad-direction": "This can only face north, east, south or west.",
    "not-a-path": "Each tile of the belt has to be beside the one before it.",
    "unknown-entity": "The clock generator does not know this entity.",
    "no-entity": "The blueprint does not have this entity any more.",
    "no-number-left": "The build has no entity number left for this. Paste it into the game, make a new blueprint of it there and paste that here.",
    "other-kind": "This is of another kind than what stands there.",
    "not-a-setting": "This entity does not have this setting.",
    "wrong-value": "This setting cannot have this value. Choose another one.",
    "circuit-sets-it": "A circuit sets this, so the blueprint does not hold it.",
    "no-module-room": "The entity does not have enough module slots.",
    "module-not-allowed": "The entity does not take this module.",
    "underground-too-far": "The two ends of an underground belt would not connect any more.",
    "belt-branches": "The belt has more than one way back.",
};

export const refused = (code: EditRefusalCode, entities: Iterable<number>, more: { reason?: string; tile?: EditRefusal["tile"] } = {}): EditRefusal =>
    ({ kind: "refused", code, reason: REASONS[code], entities: [...new Set(entities)], ...more });

/** The refusal of an edit that names an entity which the blueprint does not have */
export function missingEntity(present: ReadonlyMap<number, unknown>, numbers: Iterable<number>): EditRefusal | undefined {
    const missing = [...new Set(numbers)].filter(number => !present.has(number));
    return missing.length === 0 ? undefined : refused("no-entity", missing);
}
