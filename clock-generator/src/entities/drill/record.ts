import { EnableControlMode, ValueReferenceType } from "../../common/enable-control-types";
import { EnableControlOverrideConfigSchema, MiningDrillConfigSchema, type EnableControlOverrideConfig, type RuleSet } from "../../config/schema-entities";
import { strictObject } from "../../config/zod-issues";
import { ENABLED_BY_CIRCUIT } from "../record/enabled";
import { recordKind, type RecordOfKind } from "../record/kind";
import type { FieldPath } from "../record/refusal";
import { StatedItemSchema } from "../record/stated";

const { speed_bonus, productivity } = MiningDrillConfigSchema.shape;

const HAND_VALUES: readonly string[] = [ValueReferenceType.HAND_QUANTITY, ValueReferenceType.INSERTER_STACK_SIZE];

/** Where a rule reads the hand of an inserter, at any depth */
function handValueIn({ rules }: RuleSet, path: FieldPath): FieldPath | undefined {
    for (const [index, rule] of rules.entries()) {
        const at = [...path, "rules", index];
        if ("rules" in rule) {
            const found = handValueIn(rule, at);
            if (found !== undefined) return found;
            continue;
        }
        const side = (["left", "right"] as const).find(side => HAND_VALUES.includes(rule[side].type));
        if (side !== undefined) return [...at, side, "type"];
    }
    return undefined;
}

function handValueOf(control: EnableControlOverrideConfig | undefined): FieldPath | undefined {
    if (control?.mode !== EnableControlMode.CONDITIONAL) return undefined;
    return handValueIn(control.rule_set, ["rule_set"]) ?? (control.latch && handValueIn(control.latch.release, ["latch", "release"]));
}

export const DRILL = recordKind({
    kind: "drill",
    types: ["mining-drill"],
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
