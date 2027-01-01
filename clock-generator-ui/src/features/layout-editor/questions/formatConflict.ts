import { isItemRef, type ItemRef, type SetpointRate } from 'clock-generator/light';
import { NOTHING, SHARING_ANSWER_TEXT } from '@/utils/blueprintPaste';
import { FLOW_DIRECTIONS, LANE_FACT_COPY } from '@/utils/laneFacts';
import { ALL_DECIMALS, formatRateValue } from '@/utils/numberText';
import type { BeltConflict } from '../model/facts';

const CONFLICT_FIELD_LABELS: Record<BeltConflict['field'], string> = {
    item: 'item',
    supply_rate: 'supply rate',
    lane_end: 'lane end',
    sharing: 'lane sharing',
    stack_size: 'stack size',
    secondary_setpoint: 'secondary setpoint',
    flow_direction: 'flow direction',
};

/** Plain-English name of the belt field that joined belts disagree on */
const conflictFieldLabel = (field: BeltConflict['field']): string => CONFLICT_FIELD_LABELS[field];

/** Heading for a belt-conflict question: "Belt 1, lane 1: joined belts disagree on item" */
export function beltConflictHeading(question: BeltConflict): string {
    const where = question.subject.lane === undefined ? question.subject.label : `${question.subject.label}, lane ${question.subject.lane}`;
    return `${where}: joined belts disagree on ${conflictFieldLabel(question.field)}`;
}

function asRate(value: unknown): SetpointRate | null {
    if (typeof value === 'number') return value;
    if (typeof value === 'object' && value !== null && 'numerator' in value && 'denominator' in value) {
        const { numerator, denominator } = value;
        if (typeof numerator === 'number' && typeof denominator === 'number') return { numerator, denominator };
    }
    return null;
}

/** Formats one conflicting value of a joined belt in the site's own words */
export function conflictValueText(field: BeltConflict['field'], value: unknown, itemLabel: (item: ItemRef) => string): string {
    if (value === null) return field === 'item' ? NOTHING : 'None';
    if (isItemRef(value)) return itemLabel(value);
    if (field === 'flow_direction' && typeof value === 'number') {
        return FLOW_DIRECTIONS.find(direction => direction.value === value)?.label ?? String(value);
    }
    if (field === 'lane_end' && typeof value === 'string' && value in LANE_FACT_COPY.ends) {
        return LANE_FACT_COPY.ends[value as keyof typeof LANE_FACT_COPY.ends];
    }
    if (field === 'sharing' && (value === 'shared' || value === 'per_copy')) {
        return SHARING_ANSWER_TEXT[value];
    }
    if (field === 'supply_rate' || field === 'secondary_setpoint') {
        const rate = asRate(value);
        if (rate !== null) return `${formatRateValue(rate, { max_decimals: ALL_DECIMALS })} a second`;
    }
    if (field === 'stack_size' && typeof value === 'number') {
        return `Stack size ${value}`;
    }
    return String(value);
}

/** Plain-English label for an unused statement field in `facts.unused` */
const UNUSED_FIELD_LABELS: Readonly<Record<string, string>> = {
    ...CONFLICT_FIELD_LABELS,
    ore: 'ore',
    recipe: 'recipe',
    fuel: 'fuel',
    filters: 'filters',
    crafting_speed: 'crafting speed',
    productivity: 'productivity',
    energy_consumption_bonus: 'energy consumption bonus',
    speed_bonus: 'speed bonus',
    enable_control: 'Enabled override',
    front_end_supply: 'front-end supply',
    contents: 'starting contents',
    remove_cargo: 'remove cargo',
    output_end: 'output end',
};

export const unusedFieldLabel = (field: string): string => UNUSED_FIELD_LABELS[field] ?? field.replaceAll('_', ' ');
