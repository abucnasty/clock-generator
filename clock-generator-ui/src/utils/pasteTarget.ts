import type { ItemRef, SetpointRate } from 'clock-generator/light';
import type { SuggestedTarget } from 'clock-generator/browser';
import { copiesText, formatNumberText, formatRateText } from './numberText';
import { productKindOf } from './fluids';
import { entityLabel, nameInSentence } from './entityLabel';

export const FLUID_SETPOINT_CAPTION = 'The clock assumes fluid can always leave the machine.';
export const MODELED_FLUID_SETPOINT_CAPTION = 'The clock uses fluid made and used over each period.';

/** A target output, as the form and the export hold it */
export interface TargetValues<Rate extends SetpointRate = SetpointRate, Item extends ItemRef | null = ItemRef | null> {
    item: Item;
    items_per_second: Rate;
    copies: number;
    /** Where the next copy stands; the export states it where the selection shows copies at one spacing */
    copy_offset?: { x: number; y: number };
}

/** Decimals the target a paste fills in keeps */
const TARGET_DECIMALS = 3;

/**
 * The target a paste fills in: the suggestion's rate floored to 3 decimals. The suggestion is the most the machines
 * make, so it is never rounded up past it, and float noise from the mod (1.8000000000000003) goes. The gap to the next
 * copy comes with it where the export states one.
 */
export function targetToFill(suggestion: SuggestedTarget): TargetValues<number, ItemRef> {
    const scale = 10 ** TARGET_DECIMALS;
    const max = suggestion.target.items_per_second;
    // the small nudge keeps a value such as 1.8 (1.7999999…98 when scaled) from flooring a step too low; a nudge that
    // lands above the true maximum (22.9689999…) takes the step back, so the target never asks for more than it
    const nudged = Math.floor(max * scale + 1e-6) / scale;
    const floored = nudged > max ? nudged - 1 / scale : nudged;
    const { item, copies, copy_offset } = suggestion.target;
    return { item, items_per_second: Math.round(floored * scale) / scale, copies,
        ...(copy_offset !== undefined && { copy_offset: { x: copy_offset.x, y: copy_offset.y } }) };
}

/**
 * The Target Output row of the paste's confirm dialog, with the recipe's name given by `name`: "Target Output: Logistic
 * science pack, up to 22.968/s, 1 copy"
 */
export function targetRowLabel(target: TargetValues, name: (item: ItemRef) => string): string {
    const rate = formatRateText(target.items_per_second, { maxDecimals: TARGET_DECIMALS, productKind: productKindOf(target.item?.name ?? '') });
    return `Setpoint: ${target.item === null ? 'No item' : name(target.item)}, up to ${rate}, ${copiesText(target.copies)}`;
}

/**
 * Where the suggestion came from, and that it is a ceiling. Where it is lowered to what the belt the product is put on
 * carries, it says so, with what the machines make. Where it is lowered to the most the build can hold, it gives the
 * engine's words for the limit that decided it (`targetRateMaxOf`'s `limit`), or what the machines make where it has none.
 */
export function targetRowCaption(source: SuggestedTarget['source'], beltLimit?: SuggestedTarget['belt_limit'],
    buildLimit?: SuggestedTarget['build_limit']): string {
    const from = source === 'mod' ? 'From the Factorio export' : 'Estimated from the imported machines';
    const after = source === 'mod' ? 'You can lower the rate after importing.' : 'You can lower the rate in the Setpoint panel after importing.';
    if (buildLimit !== undefined) {
        return buildLimit.text !== null
            ? `${from}, lowered to the most the build can hold. ${buildLimit.text}`
            : `${from}, lowered to the most the build can hold. The machines make up to `
                + `${formatNumberText(buildLimit.machines_per_second, { maxDecimals: TARGET_DECIMALS })}/s. ${after}`;
    }
    if (beltLimit !== undefined) {
        if (beltLimit.lanes?.length) {
            const lanes = beltLimit.lanes.map(lane => `Lane ${lane.lane} of belt ${lane.belt} carries at most ${formatNumberText(lane.capacity)} a second.`).join(' ');
            return `${from}, lowered to what the output lanes carry. ${lanes} The machines make up to `
                + `${formatNumberText(beltLimit.machines_per_second, { maxDecimals: TARGET_DECIMALS })}/s. ${after}`;
        }
        const lowered = `lowered to what ${entityLabel('belt', beltLimit.belt_id)} carries. The machines make up to `
            + `${formatNumberText(beltLimit.machines_per_second, { maxDecimals: TARGET_DECIMALS })}/s.`;
        return source === 'mod'
            ? `From the Factorio export, ${lowered} You can lower the rate after importing.`
            : `Estimated from the imported machines, ${lowered} You can lower the rate in the Setpoint panel after importing.`;
    }
    return source === 'mod'
        ? 'From the Factorio export. This is the maximum output; you can lower the rate after importing.'
        : 'Estimated maximum output of the imported machines. You can lower the rate in the Setpoint panel after importing.';
}

/**
 * Said under the row when the target it fills is the export's suggested maximum: a clock at the machines' maximum has no
 * room to go back to its rate after a supply stop or an output blockage. Null for an estimate of the imported machines, which says it is one.
 */
export function maximumTargetNote(source: SuggestedTarget['source']): string | null {
    return source === 'mod' ? 'At the maximum the clock has no room to go back to its rate after a supply stop or an output blockage; lower the rate for headroom.' : null;
}

/** Said under the row when Target Output is already set, so the row starts unticked */
export function replacesTargetNote(current: TargetValues, name: (item: ItemRef) => string): string {
    const rate = formatRateText(current.items_per_second, { productKind: productKindOf(current.item?.name ?? '') });
    return `Tick to replace your current target (${current.item === null ? 'no item' : nameInSentence(name(current.item))} at ${rate}).`;
}

export const NO_TARGET_NOTE = 'Could not tell what the build makes. Set the setpoint after importing.';
