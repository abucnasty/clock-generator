import { proofRequested, sameItem } from 'clock-generator/light';
import type { SetpointReason } from 'clock-generator/light';
import type { CheckedLanes, ClockAlternativeRun, ClockInsight, Config, FluidModelError, LocalFeedEntry, MachineToName, SearchRangeEdge } from 'clock-generator/browser';
import type { z } from 'zod';
import { laneTakersOf } from '../utils/laneTakers';
import type { GameNames } from '../utils/gameNames';
import { withBurnerFuels } from './burnerFuels';
import { installFactsOf } from './installFacts';
import { proofIdentityKey } from './types';
import type { FactorioLookups, ProofIdentity, RecipeInfo } from './types';
import type { CheckedShiftRow, ClockAlternativeRunView, ClockAlternativeView, FuelViewData, OutputDrops, ShiftOptionsView, ShiftRangeEdge } from './resultTypes';

export type WorkerClockGenerator = typeof import('clock-generator/worker-engine');

interface RunViewDeps {
    sources?: WeakMap<ClockAlternativeView, ClockAlternativeRun['alternatives'][number]>;
    clock_generator: WorkerClockGenerator;
    screenText: (text: string) => string;
    insightView: (insight: ClockInsight) => ClockInsight;
    proof_identities: WeakMap<ClockAlternativeView, ProofIdentity>;
    proof_ledgers: Map<string, NonNullable<ClockAlternativeView['assessment']['proof_ledger']>>;
}

/**
 * The kick starts the machines of a generated clock take: the engine's own cap of the asked items (`kickStartTaken`), and none
 * for a machine that takes nothing. A machine's recipe must make back at least as much of the ingredient as it takes.
 */
export function kickStartSeedsOf(machine_facts: ClockAlternativeRun['alternatives'][number]['result']['machine_facts'], config: Config,
    clock_generator: Pick<WorkerClockGenerator, 'kickStartTaken' | 'DEFAULT_KICK_START_ITEMS'>): ClockAlternativeView['assumptions']['kickStarts'] {
    const asked = config.overrides?.kick_start_items ?? clock_generator.DEFAULT_KICK_START_ITEMS;
    return machine_facts.flatMap(({ entity_id, facts }) => {
        const outputs = facts.outputs ?? [{ item_name: facts.output_item, amount_per_craft: facts.output_per_craft }];
        return facts.inputs.filter(input => outputs.some(output => sameItem(output.item_name, input.item_name) && output.amount_per_craft >= input.amount_per_craft))
            .map(input => ({ machineId: entity_id, item: input.item_name,
                items: clock_generator.kickStartTaken(input.item_name, input.automated_insertion_limit, asked) }))
            .filter(seed => seed.items > 0);
    });
}

function shiftOptionsOf(clock_generator: WorkerClockGenerator, result: ClockAlternativeRun['alternatives'][number]['result']): ShiftOptionsView | null {
    const search = result.search;
    if (!search || search.picked === null || (search.kind !== 'shifted cycle' && search.kind !== 'moved output swing')) {
        return null;
    }
    const rows = new Map<number, CheckedShiftRow>();
    for (const candidate of search.candidates) {
        const row = rows.get(candidate.row) ?? { index: candidate.row, shifts: [] };
        row.shifts.push({ shift_ticks: candidate.setting, holds: candidate.holds });
        rows.set(candidate.row, row);
    }
    const edge = (it: SearchRangeEdge | undefined): ShiftRangeEdge | null => it ? { shift_ticks: it.setting, is_search_limit: it.is_search_limit, notes: it.notes } : null;
    const shifted = search.kind === 'shifted cycle';
    return {
        moved: shifted ? 'swings' : 'output-swing',
        chosenIndex: search.picked.row,
        chosenShiftTicks: search.picked.setting,
        movedDescription: shifted
            ? (search.moved ?? []).map(it => `${it.entity_id.type} ${it.entity_id.number}: ${it.item_names.map(clock_generator.textWords().item).join(', ')}`).join('; ')
            : `output swing ${search.picked.row}`,
        plannedTicks: shifted ? search.planned_ticks ?? null : null,
        rows: Array.from(rows.values()),
        earliest: edge(search.earliest),
        latest: edge(search.latest),
    };
}

/** The machines of a config as its texts name them: number, prototype and recipe */
function machinesToName(config: Config): MachineToName[] {
    return config.machines.map(machine => ({ id: machine.id, ...(machine.prototype !== undefined && { prototype: machine.prototype }), recipe: machine.recipe }));
}

/** The fuel plan with the part of the fuel run the page draws: the fuel levels and the fuel inserters' swings */
function fuelViewOf(clock_generator: WorkerClockGenerator, result: ClockAlternativeRun['alternatives'][number]['result'], config: Config): FuelViewData | null {
    if (!result.fuel_plan) {
        return null;
    }
    const view = result.fuel_consumption_view;
    return {
        plan: result.fuel_plan,
        machines: machinesToName(config),
        entityNames: clock_generator.entityNamesInSentence(config),
        run: view ? {
            window_cycles: view.window_cycles,
            durationTicks: view.duration_ticks,
            // the engine leaves it out where the clocks start again with the run
            clockTickAtStart: view.clock_tick_at_start ?? 0,
            fuelSwingsRecorded: view.fuel_swings_recorded,
            ranOutOfFuel: view.ran_out_of_fuel,
            levels: view.fuel_levels,
            swings: Object.fromEntries(view.transfer_history.entities
                .filter(entity => view.fuel_inserter_ids.includes(entity.entity_id))
                .map(entity => [entity.entity_id, entity.transfers.map(transfer => (
                    { start: transfer.start_tick, end: transfer.end_tick, amount: transfer.amount }
                ))])),
        } : null,
    };
}

/** The lanes where each copy has its own feed (the engine's `localFeedsOf`); none where they cannot be read: they change no clock */
function localFeedsOf(clock_generator: WorkerClockGenerator, config: Config): LocalFeedEntry[] {
    try {
        return clock_generator.localFeedsOf(config);
    } catch (error) {
        console.error('The feeds of each copy could not be read', error);
        return [];
    }
}

/**
 * How the drops onto a belt were run, where not every inserter states its own drop spot. A build with no `output_belt` and no
 * `output_lines` is 'free-lane'. Where the check of the shared lanes ran them, those of `output_belt` are together where the build
 * puts them; a drop of `output_lines` can fall back to a belt of its own (every status but `graph`), so that all, some or none
 * are. Where the check was not run ('unchecked-belt'), the drops that the build puts on the belt were not run there.
 */
function outputDropsRun(checked: CheckedLanes | null | undefined, config: Config, inserter_ids: number[], output_inserter_ids: string[]): Pick<OutputDrops, 'mode' | 'alone'> {
    const { output_belt, output_lines } = config;
    if (output_belt === undefined && output_lines === undefined) return { mode: 'free-lane' };
    const ran = checked?.line.run_with_copies === true;
    if (output_lines === undefined) {
        return { mode: ran && checked.line.output_belt !== null && inserter_ids.every(id => output_inserter_ids.includes(`inserter:${id}`)) ? 'checked-belt' : 'unchecked-belt' };
    }
    const stated = 'drops' in output_lines && output_lines.drops.some(drop => inserter_ids.includes(drop.inserter));
    if (!stated) return { mode: 'alone-belt' };
    if (!ran) return { mode: 'unchecked-belt' };
    const on_lines = new Set(checked.output_lines_statuses?.filter(it => it.status === 'graph').map(it => `${it.inserter}/${it.copy}`));
    const copies = Array.from({ length: Math.ceil(config.setpoint.copies) }, (_, copy) => copy + 1);
    const alone = inserter_ids.flatMap(id => {
        const off = copies.filter(copy => !on_lines.has(`${id}/${copy}`));
        return off.length === 0 ? [] : [{ inserterId: id, ...(off.length < copies.length && { copies: off }) }];
    });
    if (alone.length === 0) return { mode: 'checked-belt' };
    return alone.length === inserter_ids.length && alone.every(it => it.copies === undefined) ? { mode: 'alone-belt' } : { mode: 'partly-checked-belt', alone };
}

export function buildRunView(deps: RunViewDeps, run: ClockAlternativeRun | null, config: Config, keep_proof_replay = false): ClockAlternativeRunView | null {
    if (!run) {
        return null;
    }
    const { clock_generator, screenText, insightView, proof_identities, proof_ledgers } = deps;
    // the belts, inserters, chests and drills as the texts name them, by their items (the engine's entity-name.ts)
    const names = clock_generator.buildToNameOf(config);
    const entity_names = clock_generator.entityNamesInSentence(config);
    // every lane of the build once, which the rows of a clock's checked lanes are read with
    const lanes = clock_generator.buildLanesOf(config);
    const local_feeds = localFeedsOf(clock_generator, config);
    const output_inserter_ids = clock_generator.isFluidSetpoint(config) ? [] : [...clock_generator.outputArmsOf(config)];
    const price_selected = proofRequested(config, {});
    const viewOf = (clock: ClockAlternativeRun['alternatives'][number]): ClockAlternativeView => {
        const { result, ...alternative } = clock;
        // Read each actual listing before projecting it to the screen, including replacements.
        const controls = clock_generator.ordinaryOutputControls(clock, config);
        const output_binding = clock_generator.canonicalVerificationJson({
            timed: controls.timed, routes: controls.routes, period: controls.period, counter: controls.counter,
            windows: result.clock_windows, inserters: result.unplanned_inserter_clocks ?? {},
            drills: result.chest_drills ?? [], always_on: result.always_on_reasons ?? {},
            strategy: clock.strategy, beside_sources: clock.beside_sources,
            cycle_ticks: result.output_cycle_plan.total_duration.ticks,
            schedule: result.schedule, modulo: result.modulo_schedule,
            subtick: result.subtick && { clock: result.subtick.clock, schedule: result.subtick.schedule },
            rounded: clock.rounded?.window_cycle_ticks, fuel_room: result.fuel_hand_room_ticks,
        });
        const tighten_input = clock_generator.tightenSelectedInputOf({ ...alternative, result });
        const finished = clock_generator.finishedClockOf(clock);
        const even_output_swings = clock_generator.evenOutputSwings(config, result.output_cycle_plan);
        const view: ClockAlternativeView = {
            output_binding,
            id: alternative.id,
            ...(alternative.judged_output_wait !== undefined && { judged_output_wait: alternative.judged_output_wait }),
            ...(tighten_input !== undefined && { tightenInput: tighten_input }),
            ...(finished !== undefined && { finished }),
            label: screenText(alternative.label),
            description: screenText(alternative.description),
            inserterWindowCount: alternative.inserter_window_count,
            deciders: alternative.deciders,
            rankingWindowCount: alternative.ranking_window_count,
            assessment: alternative.assessment,
            assumptions: {
                machines: machinesToName(config),
                entityNames: entity_names,
                beltBufferChests: clock_generator.beltBufferChestIdsOf(config),
                lanes,
                ...(local_feeds.length > 0 && { localFeeds: local_feeds }),
                laneTakers: laneTakersOf(config),
                machineOfInserter: Object.fromEntries(config.inserters.flatMap((inserter, index) =>
                    inserter.sink.type === 'machine' ? [[inserter.id ?? index + 1, inserter.sink.id]] : [])),
                // the engine's looping ingredients (`Machine.looping_ingredients`): a craft makes at least as much as it takes
                kickStarts: kickStartSeedsOf(result.machine_facts, config, clock_generator),
                outputDrops: [...new Set(config.inserters.filter(ins => ins.sink.type === 'belt').map(ins => ins.sink.id))]
                    .map(belt_id => {
                        const inserters = config.inserters.filter(ins => ins.sink.type === 'belt' && ins.sink.id === belt_id);
                        const inserter_ids = inserters.map(ins => ins.id ?? config.inserters.indexOf(ins) + 1);
                        return { beltId: belt_id, inserterIds: inserter_ids,
                            ...(inserters.every(ins => ins.sink.type === 'belt' && ins.sink.drop !== undefined) ? { mode: 'shared-lanes' as const }
                                : outputDropsRun(alternative.checked_lanes, config, inserter_ids, output_inserter_ids)) };
                    }),
                overrides: config.overrides,
                machineFuel: config.machines.flatMap(machine => machine.fuel === undefined ? [] : [{ machineId: machine.id, fuel: machine.fuel }]),
            },
            copies: result.output_cycle_plan.production_rate.copies,
            ...(config.setpoint.counts === 'destroyed' && { counts: 'destroyed' as const }),
            verdict: alternative.verdict,
            ranking: alternative.ranking,
            qualification: alternative.qualification,
            deadlockRisk: clock_generator.deadlockRiskNote(alternative.deadlock_risks, names),
            ...(alternative.checked_lanes !== undefined && { checkedLanes: alternative.checked_lanes }),
            ...(alternative.shared_lane_loss_note !== undefined && { sharedLaneLossNote: screenText(alternative.shared_lane_loss_note) }),
            beltLabel: clock_generator.clockBeltLabel(alternative.belt),
            belt: alternative.belt,
            asBuilt: result.stability_check.as_built ?? null,
            expectedOutputItems: result.stability_check.expected_output_items,
            terminalSwingCount: result.used_terminal_swing_count,
            ...(even_output_swings !== undefined && { evenOutputSwings: even_output_swings }),
            outputInserterIds: output_inserter_ids,
            cycleTicks: result.output_cycle_plan.total_duration.ticks,
            blueprintString: clock_generator.encodeBlueprintFileBrowser(clock_generator.blueprintFileFor(result)),
            install: installFactsOf(result),
            transferHistory: result.serializable_transfer_history,
            // the columns go as they are, copied by the structured clone (never transferred: alternatives share them)
            stateTransitionHistory: clock_generator.toPortable(result.serializable_state_transition_history),
            fuelView: fuelViewOf(clock_generator, result, config),
            clockWindows: result.clock_windows,
            alwaysOnReasons: result.always_on_reasons ?? {},
            insights: alternative.insights.map(insightView),
            shiftOptions: shiftOptionsOf(clock_generator, result),
            simulationDurationTicks: result.simulation_duration.ticks,
            ...(alternative.rounded && { roundedWindowCycleTicks: alternative.rounded.window_cycle_ticks, roundedRunsFast: alternative.rounded.runs_fast }),
            strategy: alternative.strategy,
            swingBackoffReport: result.swing_backoff_report ?? null,
            inserterClocks: result.unplanned_inserter_clocks ?? {},
            ...(alternative.prism_counts !== undefined && { prism_counts: alternative.prism_counts }),
            ...(alternative.prism_estimate !== undefined && { prism_estimate: alternative.prism_estimate }),
            backedUpBelts: alternative.belt?.kind === 'backed_up',
            replayReadsConfig: true,
            ...(result.output_witness !== undefined && { outputWitness: result.output_witness }),
        };
        deps.sources?.set(view, clock);
        const ledger = alternative.assessment.proof_ledger;
        if ((price_selected || keep_proof_replay) && ledger !== undefined && clock_generator.hasPricedProof(ledger)) {
            const proof_identity = { id: alternative.id, clock_sha256: clock_generator.clockHash(result.subtick ?? result) };
            proof_identities.set(view, proof_identity);
            if (price_selected) {
                view.proofIdentity = proof_identity;
                proof_ledgers.set(proofIdentityKey(proof_identity), ledger);
            }
        }
        return view;
    };
    const alternatives = run.alternatives.map(viewOf);
    // the same clock made with shared windows, listed after it
    const also = run.also?.flatMap(it => buildRunView(deps, it, config, keep_proof_replay) ?? []);
    // the clocks the run made, for the per-branch clock that is made from them
    const merged_windows = run.merged_windows === undefined ? undefined
        : Object.fromEntries(Object.entries(run.merged_windows).map(([index, clock]) => {
            const view = viewOf(clock);
            view.windowMergeCost = clock_generator.windowMergeCostOf(clock);
            return [index, view];
        }));
    return { signature: run.signature, alternatives, ...(merged_windows === undefined ? {} : { merged_windows }),
        ...(also?.length ? { also } : {}), ...(run.parts !== undefined && { parts: run.parts }),
        ...(run.wider_composition !== undefined && { wider_composition: run.wider_composition }),
        ...(run.merged_signatures !== undefined && { merged_signatures: run.merged_signatures }) };
}

/** The refusals of a fluid build in words for the user; the engine's own error of shared lanes is in such words already */
export const FLUID_MODEL_MESSAGE: Record<Exclude<FluidModelError['code'], 'SharedLanes'>, string> = {
    InvalidPeriod: 'The fluid rate needs a different period.',
    InvalidOpening: 'The starting fluid stock is outside the storage limits.',
    InvalidPort: 'Connect the foundry ports for the selected fluid.',
    StaleTopology: 'Paste the build again: its fluid connections no longer match the machines.',
    UnresolvedCapacity: 'The fluid storage capacity is unknown for this build.',
    UnresolvedBoundary: 'Close the open pipe end, or include the whole pipe system in the paste.',
    ConflictingVolume: 'The fluid storage volumes disagree.',
    UnsupportedPath: 'This fluid path is unsupported.',
    UnsupportedRecipe: 'This fluid path uses an unsupported recipe.',
    InfeasibleQuota: 'The foundries and inserters cannot sustain this fluid rate.',
    Precision: 'Use a fluid rate with fewer decimal places.',
    Unsolved: 'Check could not balance fluid stock over the period.',
};

/** The engine's reason for a refused setpoint, where the issue carries one */
export function reasonOf(issue: object): { reason?: SetpointReason } {
    const reason = (issue as { params?: { reason?: SetpointReason } }).params?.reason;
    return reason === undefined ? {} : { reason };
}

export function buildLookups(clock_generator: WorkerClockGenerator, game_names: GameNames, hidden_recipes: string[]): FactorioLookups {
    const data = clock_generator.FactorioDataService;
    const recipe_names = data.getAllRecipeNames();
    const no_quality_recipes: string[] = [];
    const recipe_variants: FactorioLookups['recipeVariants'] = new Map();
    for (const name of recipe_names) {
        try {
            const raw = data.findRecipe(name);
            if (raw === null) continue;
            if (raw.allow_quality === false) no_quality_recipes.push(name);
            const variants = new Map<typeof clock_generator.ITEM_QUALITIES[number], RecipeInfo>();
            const itemNames = (parts: ReturnType<WorkerClockGenerator['recipeWithItemQuality']>['ingredients']) => Array.isArray(parts)
                ? parts.filter(part => part.type !== 'fluid').map(part => part.name) : [];
            for (const quality of clock_generator.ITEM_QUALITIES) {
                try {
                    const variant = clock_generator.recipeWithItemQuality(raw, quality);
                    variants.set(quality, {
                        ingredients: itemNames(variant.ingredients),
                        results: itemNames(variant.results),
                        output: clock_generator.setpointOutputOfRecipe(variant),
                    });
                } catch {
                    // This quality or an override on a recipe part is unavailable.
                }
            }
            recipe_variants.set(name, variants);
        } catch {
            // a recipe the generator cannot use has no info
        }
    }
    const recipe_categories: Record<string, string[]> = {};
    for (const recipe of data.getAllRecipes()) recipe_categories[recipe.name] = recipe.categories;
    const crafting_machines = { machines: withBurnerFuels(data.getAllCraftingMachines(), data.getAllItemPrototypeFields()), recipeCategories: recipe_categories };
    const item_names = data.getAllItemNames();
    const item_stack_sizes: Record<string, number> = {};
    for (const name of item_names) {
        try { item_stack_sizes[name] = data.findItemOrThrow({ name, quality: 'normal' }).stack_size; } catch { /* skip unknown */ }
    }
    return { recipeNames: recipe_names, noQualityRecipes: no_quality_recipes, itemNames: item_names, resourceNames: data.getAllResourceNames(), recipeVariants: recipe_variants, names: game_names, hiddenRecipes: hidden_recipes, craftingMachines: crafting_machines, itemStackSizes: item_stack_sizes };
}

/** Validate each entry of a pasted list, throwing on the first one the schema rejects */
export function validateEntries<T>(schema: z.ZodType<T>, entries: unknown, label: string): T[] {
    if (!Array.isArray(entries)) return [];
    return entries.map((entry, i) => {
        const result = schema.safeParse(entry);
        if (!result.success) {
            throw new Error(`Invalid ${label} at index ${i}: ${result.error.issues[0]?.message || 'Unknown error'}`);
        }
        return result.data;
    });
}

/** The inserters a note on lanes is about, each once, in order; none where the lanes cannot be read, as the note then says nothing */
export function insertersOf(lanes: () => readonly { inserter_ids: readonly number[] }[]): number[] {
    try {
        return [...new Set(lanes().flatMap(lane => lane.inserter_ids))].sort((a, b) => a - b);
    } catch {
        return [];
    }
}
