import { EnableControlMode } from 'clock-generator/light';
import type { CopyFromOption } from '@/components/fields/EnableControlModal';
import type { DrillFormData, EnableControlOverride } from '@/utils/configForm/formData';
import { speedBonusOfPercent } from '@/utils/drillsSection';
import { editableRule } from '@/utils/enableControlDraft';
import { decimalInputToken } from '@/utils/numberText';
import { firstOfEach, type EditorEntity, type EntityOf } from '../model/entities';
import type { BuildFacts } from '../model/facts';
import { entityRowOf, resolvedFieldOf } from '../model/resolved';

export type DrillEntity = EntityOf<'drill'>;

/** Lowest mining speed bonus the game counts (-80%, i.e. -0.8). */
export const MIN_DRILL_SPEED_BONUS = -0.8;

/** Active row in the chosen section, falling back to held-back or whole-build rows (O(1) indexed lookup). */
export function drillRowOf(entity: DrillEntity, facts: Pick<BuildFacts, 'whole_rows' | 'whole_row_index' | 'held_back_rows'>): DrillFormData | null {
    if (entity.row !== null) return entity.row;
    if (facts.whole_row_index !== undefined || facts.held_back_rows !== undefined) {
        return entityRowOf(entity, facts);
    }
    if (entity.id === null || facts.whole_rows === null) return null;
    return facts.whole_rows.drills.find(row => row.id === entity.id) ?? null;
}

/** Active enable rule override on a drill; `undefined` when unset or stored as `AUTO`. */
export function effectiveDrillRuleOf(entity: DrillEntity): EnableControlOverride | undefined {
    const rule = entity.stated.enable_control;
    return rule === undefined || rule.mode === EnableControlMode.AUTO ? undefined : rule;
}

/** True when the drill has a non-Auto enable rule override. */
export const hasDrillRuleOverride = (entity: DrillEntity): boolean => effectiveDrillRuleOf(entity) !== undefined;

/** Copy-from options listing all other drills in the build that have an explicit enable rule. */
export function drillRuleCopySourcesOf(
    all_entities: readonly EditorEntity[],
    exclude_number: number,
    titleOf: (entity: EditorEntity) => string,
): CopyFromOption[] {
    return firstOfEach(all_entities)
        .filter((entity): entity is DrillEntity => entity.kind === 'drill' && entity.entity_number !== exclude_number)
        .flatMap(entity => {
            const rule = effectiveDrillRuleOf(entity);
            const editable = rule === undefined ? undefined : editableRule(rule);
            return editable === undefined ? [] : [{ label: titleOf(entity), override: editable }];
        });
}

export type ParsedNumber =
    | { kind: 'empty' }
    | { kind: 'valid'; value: number }
    | { kind: 'invalid'; message: string };

/** Parses mining speed bonus percent text (>= -80%), returning the decimal `speed_bonus` value. */
export function parseDrillSpeedPercent(text: string): ParsedNumber {
    const trimmed = text.trim();
    if (trimmed === '') return { kind: 'empty' };
    const token = decimalInputToken(trimmed);
    if (!/^-?\d+(?:\.\d+)?$/.test(token)) return { kind: 'invalid', message: 'Enter a number.' };
    const percent = Number(token);
    if (!Number.isFinite(percent) || percent < -80) return { kind: 'invalid', message: 'Enter -80 or more.' };
    return { kind: 'valid', value: speedBonusOfPercent(percent) };
}

/** Parses mining productivity percent text (>= 0%). */
export function parseDrillProductivity(text: string): ParsedNumber {
    const trimmed = text.trim();
    if (trimmed === '') return { kind: 'empty' };
    const token = decimalInputToken(trimmed);
    if (!/^-?\d+(?:\.\d+)?$/.test(token)) return { kind: 'invalid', message: 'Enter a number.' };
    const value = Number(token);
    if (!Number.isFinite(value) || value < 0) return { kind: 'invalid', message: 'Enter 0 or more.' };
    return { kind: 'valid', value };
}

/** Unused stated fields on a drill reported by the last read. */
export function unusedDrillFieldsOf(entity: DrillEntity, facts: BuildFacts): {
    ore: boolean;
    speed_bonus: boolean;
    productivity: boolean;
    enable_control: boolean;
} {
    return {
        ore: entity.stated.ore !== undefined && resolvedFieldOf(entity, facts, 'ore').state === 'unused',
        speed_bonus: entity.stated.speed_bonus !== undefined && resolvedFieldOf(entity, facts, 'speed_bonus').state === 'unused',
        productivity: entity.stated.productivity !== undefined && resolvedFieldOf(entity, facts, 'productivity').state === 'unused',
        enable_control: hasDrillRuleOverride(entity) && resolvedFieldOf(entity, facts, 'enable_control').state === 'unused',
    };
}
