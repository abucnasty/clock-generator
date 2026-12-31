/** A mining drill has no hand, so its rule cannot read one. This file loads no zod, since the edits of the page use it. */
import { EnableControlMode, ValueReferenceType } from "../../common/enable-control-types";
import type { EnableControlOverrideConfig, RuleSet } from "../../config/schema-entities";
import type { FieldPath } from "./refusal";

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

/** The path of the first value in a rule that is about the hand of an inserter */
export function handValueOf(control: EnableControlOverrideConfig | undefined): FieldPath | undefined {
    if (control?.mode !== EnableControlMode.CONDITIONAL) return undefined;
    return handValueIn(control.rule_set, ["rule_set"]) ?? (control.latch && handValueIn(control.latch.release, ["latch", "release"]));
}
