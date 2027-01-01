import { Option, type ImportList, type ImportSelections, sameItem, type ItemRef, type SetpointRate, entityLabel } from 'clock-generator/light';
import type { Config, RepeatedUnitConversionPlan, SuggestedTarget, ImportInputs, LayoutRoutePiece } from 'clock-generator/browser';
import type { TargetValues } from '@/utils/pasteTarget';
import type { PasteReferenceWarning } from '@/utils/pastePreview';
import type { PastedEntities, PastedBlueprint } from '@/worker/types';
import type { ImportReduction } from '@/utils/importReduction';

/** A value of a machine the user typed over in the dialog, by the machine's entity number in the blueprint */
export type MachineOverrides = Readonly<Record<number, { crafting_speed?: number; productivity?: number }>>;

export const TARGET_CAPTION_ID = 'paste-target-caption';

export const TARGET_MAXIMUM_ID = 'paste-target-maximum';

export const TARGET_REPLACES_ID = 'paste-target-replaces';

export const IMPORT_CAUSES_ID = 'paste-import-causes';

export const CLOCK_CAUSES_ID = 'paste-clock-causes';

export const GROUND_INSERTERS_ID = 'paste-ground-inserters';

export const IMPORT_LINE_ID = 'paste-import-line';

export const IMPORT_PROGRESS_ID = 'paste-import-progress';
/** Why the Layout view cannot open the paste, which describes its button */
export const LAYOUT_HINT_ID = 'paste-layout-hint';


export const freshImportSelections = (): ImportSelections => ({ target: true, machines: true, drills: true, inserters: true, belts: true, chests: true });

export const sameUnits = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every(unit => b.includes(unit));


/**
 * A pasted blueprint while the confirm dialog is open: the text, what the user chose and typed, and the import's last
 * answer for them. The import is asked again after each answer and each change of the profile, the setpoint item or copies.
 */
export interface BlueprintSession {
    text: string;
    answers: ImportInputs["answers"];
    circuit_recipes?: ImportInputs['circuit_recipes'];
    inserter_filters: NonNullable<ImportInputs['inserterFilters']>;
    profile_id: string;
    setpoint: TargetValues;
    overrides: MachineOverrides;
    /**
     * The values among `overrides` typed while the check of a section's copies was awaited: a split gives them to every copy.
     * Null once a value was typed with the copies refused, or on Whole build: from then on each value is its machine's own.
     */
    typed_before_split?: MachineOverrides | null;
    /** The manual scope, before any product narrows it; none is the whole paste. */
    selection: readonly number[];
    /** Undefined for ordinary selection, null while waiting for a terminal product. */
    product?: ItemRef | null;
    /** The setpoint is the import's suggestion, which follows each answer, until the user types one */
    suggested: boolean;
    /** The user chose or cleared the item itself */
    item_edited: boolean;
    /** The user chose to keep this copy section as drawn. */
    prefer_whole_section?: boolean;
    pasted: PastedBlueprint;
    /** The last ask failed: the dialog says so and imports nothing */
    failed: boolean;
    /**
     * The whole paste's route pieces, kept from the first reply that gave them for this text: a recheck of the same text
     * asks without them, and they go back on each reply, so the picture keeps the same pieces across answers
     */
    route_pieces?: readonly LayoutRoutePiece[];
}

/** What the dialog of a pasted blueprint can change in its session; the import is asked again where it can move the answer */
export type BlueprintChange = Partial<Pick<BlueprintSession, 'answers' | 'circuit_recipes' | 'inserter_filters' | 'profile_id' | 'setpoint' | 'item_edited' | 'overrides' | 'typed_before_split' | 'selection' | 'product' | 'prefer_whole_section'>>;

export function hasCurrentProduct(session: BlueprintSession): boolean {
    const selected = session.pasted.selection;
    const choice = session.pasted.products?.find(product => sameItem(product.item, session.product));
    return choice !== undefined && choice.unavailable === undefined && selected != null && sameItem(selected.product, choice.item)
        && sameUnits(selected.units, choice.units)
        && sameItem(session.setpoint.item, choice.item);
}

/**
 * The item and copies of the setpoint that holds after import, which the import is asked with: the row's where it is ticked
 * (none where it has no item: Import then clears the setpoint), else the open build's; a build with no item asks with the row's
 */
export function heldSetpoint({ product, setpoint }: Pick<BlueprintSession, 'setpoint' | 'product'>, ticked: boolean, current: TargetValues): Pick<TargetValues, 'item' | 'copies'> {
    if (product !== undefined) return { item: product, copies: setpoint.copies };
    return { item: ticked || current.item === null ? setpoint.item : current.item, copies: ticked ? setpoint.copies : current.copies };
}

/** The entity number of each pasted machine, by its row id in the paste */
export const machineNumbersOf = (pasted: PastedBlueprint): Map<number, number> =>
    new Map(pasted.entities.flatMap(entity => entity.row?.list === 'machines' ? [[entity.row.id, entity.entity_number] as const] : []));


function applyMachineOverrides(machines: Config['machines'], overrides: MachineOverrides, number_of: ReadonlyMap<number, number>,
    sourceId: (id: number) => number | undefined = id => id): Config['machines'] {
    if (Object.keys(overrides).length === 0) return machines;
    return machines.map(machine => {
        const source = sourceId(machine.id);
        const typed = source === undefined ? undefined : overrides[number_of.get(source) ?? -1];
        return typed ? { ...machine, ...typed } : machine;
    });
}

/** The pasted lists, each row with the number of its entity in the blueprint; a belt has the lowest number of its pieces */
function withEntityNumbers(pasted: PastedBlueprint): Pick<PastedEntities, ImportList> {
    const numbers = new Map<string, number>();
    for (const { row, entity_number } of pasted.entities) {
        if (row === undefined) continue;
        const key = `${row.list}:${row.id}`;
        numbers.set(key, Math.min(entity_number, numbers.get(key) ?? entity_number));
    }
    const numbered = <Row extends { id?: number }>(list: ImportList, rows: Row[]): Row[] => rows.map(row => {
        const entity_number = numbers.get(`${list}:${row.id}`);
        return entity_number === undefined ? row : { ...row, entity_number };
    });
    return { machines: numbered('machines', pasted.machines), drills: numbered('drills', pasted.drills), inserters: numbered('inserters', pasted.inserters),
        belts: numbered('belts', pasted.belts), chests: numbered('chests', pasted.chests) };
}

/** Whether a machine of these numbered rows has another speed or productivity than the paste gave it: the user typed over it */
export function hasTypedValues(pasted: PastedBlueprint, machines: Config['machines']): boolean {
    const number_of = machineNumbersOf(pasted);
    const pasted_of = new Map(pasted.machines.map(machine => [number_of.get(machine.id), machine]));
    return machines.some(machine => {
        const source = pasted_of.get(machine.entity_number);
        return source !== undefined && (source.crafting_speed !== machine.crafting_speed || source.productivity !== machine.productivity);
    });
}

/** What the confirm dialog shows of a pasted blueprint: its lists, numbered before a split renumbers the rows, with the values the user typed over */
export function pendingBlueprintImport(session: BlueprintSession): PendingImport {
    const { pasted } = session;
    const rows = withEntityNumbers(pasted);
    const machines = applyMachineOverrides(rows.machines, session.overrides, machineNumbersOf(pasted));
    const suggestion = Option.toNullable(pasted.suggested_target);
    const values = { ...session.setpoint, ...(pasted.copy_offset !== null && { copy_offset: { ...pasted.copy_offset } }) };
    return {
        ...pasted, ...rows, machines, blueprint: session,
        fill: values.item === null ? null : { values: { ...values, item: values.item }, source: suggestion?.source ?? 'inferred',
            ...(suggestion?.belt_limit !== undefined && { belt_limit: suggestion.belt_limit }),
            ...(suggestion?.build_limit !== undefined && { build_limit: suggestion.build_limit }) },
    };
}

/** A pending paste with a repeated-unit candidate's entities, fluid topology and setpoint. */
export const withCandidateBuild = (pending: PendingImport, candidate: Config): PendingImport => ({
    ...pending, machines: candidate.machines, inserters: candidate.inserters, belts: candidate.belts,
    chests: candidate.chests ?? [], drills: candidate.drills?.configs ?? [],
    // connections that the candidate goes without stay on the form, which then says that they were dropped
    fluid_topology: candidate.fluid_topology ?? pending.fluid_topology, fill: { ...pending.fill!, values: candidate.setpoint },
});

/** A unit plan's candidate with the values typed over its machines; the plan's own candidate where none was typed */
export function withUnitOverrides(candidate: Config, kept_of: ReadonlyMap<number, number>, number_of: ReadonlyMap<number, number>, overrides: MachineOverrides): Config {
    const machines = applyMachineOverrides(candidate.machines, overrides, number_of, id => kept_of.get(id));
    return machines === candidate.machines ? candidate : { ...candidate, machines };
}


/** Two sets of typed values as one: where both have a value of a machine, the later one counts */
export function mergedOverrides(earlier: MachineOverrides, later: MachineOverrides): MachineOverrides {
    const out: Record<number, MachineOverrides[number]> = { ...earlier };
    for (const [number, values] of Object.entries(later)) out[Number(number)] = { ...out[Number(number)], ...values };
    return out;
}

const withoutMachines = (overrides: MachineOverrides, numbers: ReadonlySet<number>): MachineOverrides =>
    Object.fromEntries(Object.entries(overrides).filter(([number]) => !numbers.has(Number(number))));

/** A value typed over a machine of the pasted lists; `awaited`: what was typed since the copies are awaited, null where they are not */
export function typedOverMachine({ overrides }: BlueprintSession, number: number, values: MachineOverrides[number], awaited: MachineOverrides | null): BlueprintChange {
    return {
        overrides: mergedOverrides(overrides, { [number]: values }),
        typed_before_split: awaited && mergedOverrides(awaited, { [number]: values }),
    };
}

/** The session at a change: what was typed under a split joins its own values, and what still waits for a split stays apart */
export function withPlanOverrides(session: BlueprintSession, plan_overrides: MachineOverrides, awaited: MachineOverrides | null): BlueprintSession {
    return {
        ...session, overrides: mergedOverrides(session.overrides, plan_overrides),
        typed_before_split: withoutMachines(awaited ?? {}, new Set(Object.keys(plan_overrides).map(Number))),
    };
}

/**
 * The values typed under a unit plan, by entity number, on each machine that the plan says is the same: the kept one and its
 * copies. The kept machine's own value comes first where the plan now pairs machines that were typed apart.
 */
export function overridesInEveryCopy(plan: RepeatedUnitConversionPlan, typed: MachineOverrides, number_of: ReadonlyMap<number, number>): MachineOverrides {
    const out: Record<number, MachineOverrides[number]> = {};
    plan.units.forEach((kept, index) => {
        if (!kept.kept) return;
        const family = [...plan.units.filter(unit => unit.copy_of === index && unit !== kept), kept];
        kept.machines.forEach((_, place) => {
            const numbers = family.flatMap(unit => number_of.get(unit.machines[place]) ?? []);
            const values: MachineOverrides[number] = Object.assign({}, ...numbers.map(number => typed[number]));
            if (Object.keys(values).length > 0) for (const number of numbers) out[number] = values;
        });
    });
    return out;
}


/** Describe the destination of this exact preview without suggesting a silent rebind or renumber. */
export function crossingText(warning: PasteReferenceWarning): string {
    const imported = warning.direction === 'incoming-to-retained';
    return `${imported ? 'Imported' : 'Retained'} ${entityLabel(warning.owner_type, warning.owner_id)} ${warning.slot}`
        + ` → ${imported ? 'retained' : 'imported'} ${entityLabel(warning.endpoint_type, warning.endpoint_id)}`
        + (warning.destination_exists ? '.' : ' (missing from the resulting build).');
}


export interface PendingImport extends PastedEntities {
    /** Set for a pasted blueprint */
    blueprint?: BlueprintSession;
    original?: PendingImport;
    reduction?: ImportReduction;
    repeated_source_key?: string;
    original_selections?: ImportSelections;
    /** The Target Output the paste can fill in, and where it came from; null when it could not tell */
    fill: { values: TargetValues<SetpointRate, ItemRef>; source: SuggestedTarget['source']; belt_limit?: SuggestedTarget['belt_limit'];
        build_limit?: SuggestedTarget['build_limit'] } | null;
}
