import { entityLabel, modeledFluidProducts, sameItem, type ItemRef, type SetpointRate } from 'clock-generator/light';
import type { Config, ImportBuild, SuggestedTarget } from 'clock-generator/browser';
import { formatNumberText } from './numberText';
import { isFluidSetpoint } from './fluids';
import { highestRoundedRate } from './targetRateLimit';

export const FLUID_SETPOINT_CAPTION = 'The clock assumes fluid can always leave the machine.';
export const MODELED_FLUID_SETPOINT_CAPTION = 'The clock uses fluid made and used over each period.';

/** Caption under the rate field for a fluid setpoint; null when the setpoint is not a fluid. */
export function fluidSetpointCaption(
    setpoint: Parameters<typeof isFluidSetpoint>[0],
    fluid_topology?: Config['fluid_topology'],
): string | null {
    if (!isFluidSetpoint(setpoint)) return null;
    return modeledFluidProducts(fluid_topology).some(entry => sameItem(entry, setpoint.item))
        ? MODELED_FLUID_SETPOINT_CAPTION
        : FLUID_SETPOINT_CAPTION;
}

/** A target output, as the form and the export hold it */
interface TargetValues<Rate extends SetpointRate = SetpointRate, Item extends ItemRef | null = ItemRef | null> {
    item: Item;
    items_per_second: Rate;
    copies: number;
    /** Where the next copy stands; the export states it where the selection shows copies at one spacing */
    copy_offset?: { x: number; y: number };
}

/** Decimals of what the machines make, in the captions */
const TARGET_DECIMALS = 3;

/**
 * The target a paste fills in: the suggestion's rate, the most the machines make in all its copies, as the highest rounded
 * setpoint. The gap to the next copy comes with it where the export states one.
 */
export function targetToFill(suggestion: SuggestedTarget): TargetValues<number, ItemRef> {
    const { item, items_per_second, copies, copy_offset } = suggestion.target;
    return { item, items_per_second: highestRoundedRate(items_per_second), copies,
        ...(copy_offset !== undefined && { copy_offset: { x: copy_offset.x, y: copy_offset.y } }) };
}

/**
 * The setpoint and suggestion a fresh paste starts with: null item and rate 1 when the paste has several end products
 * (the user chooses one) or suggests no target; otherwise the suggested item and its highest rounded rate at `copies`.
 */
export function suggestedPasteSetpoint(
    pasted: Pick<ImportBuild, 'suggested_target' | 'products'>,
    copies = 1,
): { setpoint: TargetValues<number>; suggestion: SuggestedTarget | null } {
    if ((pasted.products?.length ?? 0) > 1 || pasted.suggested_target === null) {
        return { setpoint: { item: null, items_per_second: 1, copies }, suggestion: null };
    }
    const filled = targetToFill(pasted.suggested_target);
    return {
        setpoint: { item: filled.item, items_per_second: filled.items_per_second, copies },
        suggestion: pasted.suggested_target,
    };
}

/**
 * Where the suggestion came from, and that it is a ceiling. Where it is lowered to what the belt the product is put on
 * carries, it says so, with what the machines make. Where it is lowered to the most the build can hold, it gives the
 * engine's words for the limit that decided it (`targetRateMaxOf`'s `limit`), or what the machines make where it has none.
 */
export function targetRowCaption(source: SuggestedTarget['source'], belt_limit?: SuggestedTarget['belt_limit'],
    build_limit?: SuggestedTarget['build_limit']): string {
    const from = source === 'mod' ? 'From the Factorio export' : 'Estimated from the machines';
    const lower = 'You can lower the rate in Setpoint.';
    if (build_limit !== undefined) {
        return build_limit.text !== null
            ? `${from}, lowered to the most the build can hold. ${build_limit.text}`
            : `${from}, lowered to the most the build can hold. The machines make up to `
                + `${formatNumberText(build_limit.machines_per_second, { max_decimals: TARGET_DECIMALS })}/s. ${lower}`;
    }
    if (belt_limit !== undefined) {
        if (belt_limit.lanes?.length) {
            const lanes = belt_limit.lanes.map(lane => `Lane ${lane.lane} of belt ${lane.belt} carries at most ${formatNumberText(lane.capacity)} a second.`).join(' ');
            return `${from}, lowered to what the output lanes carry. ${lanes} The machines make up to `
                + `${formatNumberText(belt_limit.machines_per_second, { max_decimals: TARGET_DECIMALS })}/s. ${lower}`;
        }
        return `${from}, lowered to what ${entityLabel('belt', belt_limit.belt_id)} carries. The machines make up to `
            + `${formatNumberText(belt_limit.machines_per_second, { max_decimals: TARGET_DECIMALS })}/s. ${lower}`;
    }
    return source === 'mod'
        ? 'From the Factorio export. This is the maximum output; you can lower the rate in Setpoint.'
        : `Estimated maximum output of the machines, rounded down. ${lower}`;
}

export const NO_TARGET_NOTE = 'Could not tell what the build makes. Choose an item in Setpoint.';
