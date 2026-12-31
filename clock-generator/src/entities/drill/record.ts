import { EnableControlOverrideConfigSchema, MiningDrillConfigSchema } from "../../config/schema-entities";
import { strictObject } from "../../config/zod-issues";
import { ENABLED_BY_CIRCUIT } from "../record/enabled";
import { handValueOf } from "../record/hand-value";
import { recordKind, type RecordOfKind } from "../record/kind";
import { StatedItemSchema } from "../record/stated";

const { speed_bonus, productivity } = MiningDrillConfigSchema.shape;

export const DRILL = recordKind({
    kind: "drill",
    blueprint: {},
    items: { module_inventory: 2 },
    circuit_set: ENABLED_BY_CIRCUIT,
    stated: {
        ore: StatedItemSchema,
        overrides: strictObject({ speed_bonus, productivity, enable_control: EnableControlOverrideConfigSchema }).partial(),
    },
}, ({ entity_number, overrides }) => {
    const hand = handValueOf(overrides?.enable_control);
    return hand && { path: ["overrides", "enable_control", ...hand], reason: `The rule of mining drill ${entity_number} reads the hand of an inserter, and a mining drill has no hand.` };
});
export type DrillRecord = RecordOfKind<typeof DRILL>;
