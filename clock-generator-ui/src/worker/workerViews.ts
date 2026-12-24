import { ItemSet, proofRequested } from 'clock-generator/light';
import type { SetpointReason } from 'clock-generator/light';
import type { ClockAlternativeRun, ClockInsight, Config, FluidModelError, LocalFeedEntry, MachineToName, SearchRangeEdge } from 'clock-generator/browser';
import type { z } from 'zod';
import { laneTakersOf } from '../utils/laneTakers';
import type { GameNames } from '../utils/gameNames';
import { withBurnerFuels } from './burnerFuels';
import { installFactsOf } from './installFacts';
import { proofIdentityKey } from './types';
import type { FactorioLookups, ProofIdentity, RecipeInfo } from './types';
import type { CheckedShiftRow, ClockAlternativeRunView, ClockAlternativeView, FuelViewData, ShiftOptionsView, ShiftRangeEdge } from './resultTypes';

export type WorkerClockGenerator = typeof import('clock-generator/worker-engine');

interface RunViewDeps {
    sources?: WeakMap<ClockAlternativeView, ClockAlternativeRun['alternatives'][number]>;
    clock_generator: WorkerClockGenerator;
    screenText: (text: string) => string;
    insightView: (insight: ClockInsight) => ClockInsight;
    proof_identities: WeakMap<ClockAlternativeView, Promise<ProofIdentity | undefined>>;
    proof_ledgers: Map<string, NonNullable<ClockAlternativeView['assessment']['proof_ledger']>>;
    isCurrentRun: (run_id: number) => boolean;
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

export function buildRunView(deps: RunViewDeps, run: ClockAlternativeRun | null, config: Config, run_id: number, keep_proof_replay = false): ClockAlternativeRunView | null {
    if (!run) {
        return null;
    }
    const { clock_generator, screenText, insightView, proof_identities, proof_ledgers, isCurrentRun } = deps;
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
        const view: ClockAlternativeView = {
            output_binding,
            id: alternative.id,
            ...(alternative.judged_output_wait !== undefined && { judged_output_wait: alternative.judged_output_wait }),
            ...(tighten_input !== undefined && { tightenInput: tighten_input }),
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
                kickStarts: result.machine_facts.flatMap(({ entity_id, facts }) => {
                    const outputs = new ItemSet(facts.outputs?.map(output => output.item_name)
                        ?? clock_generator.FactorioDataService.findRecipeOrThrow(facts.recipe).results.map(output => output.name));
                    return facts.inputs.filter(input => outputs.has(input.item_name))
                        .map(input => ({ machineId: entity_id, item: input.item_name,
                            items: config.overrides?.kick_start_items ?? clock_generator.DEFAULT_KICK_START_ITEMS }));
                }),
                outputDrops: [...new Set(config.inserters.filter(ins => ins.sink.type === 'belt').map(ins => ins.sink.id))]
                    .map(belt_id => {
                        const inserters = config.inserters.filter(ins => ins.sink.type === 'belt' && ins.sink.id === belt_id);
                        return { beltId: belt_id, inserterIds: inserters.map(ins => ins.id ?? config.inserters.indexOf(ins) + 1),
                            mode: inserters.every(ins => ins.sink.type === 'belt' && ins.sink.drop !== undefined) ? 'shared-lanes' as const : 'free-lane' as const };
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
            backedUpBelts: alternative.belt?.kind === 'backed_up',
            replayReadsConfig: true,
            ...(result.output_witness !== undefined && { outputWitness: result.output_witness }),
        };
        deps.sources?.set(view, clock);
        const ledger = alternative.assessment.proof_ledger;
        if ((price_selected || keep_proof_replay) && ledger !== undefined && clock_generator.hasPricedProof(ledger) && globalThis.crypto?.subtle !== undefined) {
            const input = clock_generator.clockIdentityInput(result.subtick ?? result);
            const identity = JSON.stringify({ blueprint: clock_generator.encodeBlueprintFileBrowser(input.blueprint), schedule: input.schedule });
            proof_identities.set(view, crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity)).then(digest => {
                if (!isCurrentRun(run_id)) return;
                const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
                const proof_identity = { id: alternative.id, clock_sha256: hash };
                if (price_selected) {
                    view.proofIdentity = proof_identity;
                    proof_ledgers.set(proofIdentityKey(proof_identity), ledger);
                }
                return proof_identity;
            }, () => undefined));
        }
        return view;
    };
    const alternatives = run.alternatives.map(viewOf);
    // the same clock made with shared windows, listed after it
    const also = run.also?.flatMap(it => buildRunView(deps, it, config, run_id, keep_proof_replay) ?? []);
    // the clocks the run made, for the per-branch clock that is made from them
    const merged_windows = run.merged_windows === undefined ? undefined
        : Object.fromEntries(Object.entries(run.merged_windows).map(([index, clock]) => {
            const view = viewOf(clock);
            view.windowMergeCost = clock_generator.windowMergeCostOf(clock);
            return [index, view];
        }));
    return { signature: run.signature, alternatives, ...(merged_windows === undefined ? {} : { merged_windows }),
        ...(also?.length ? { also } : {}), ...(run.parts !== undefined && { parts: run.parts }),
        ...(run.wider_composition !== undefined && { wider_composition: run.wider_composition }) };
}

export const FLUID_MODEL_MESSAGE: Record<FluidModelError['code'], string> = {
    InvalidPeriod: 'The fluid rate needs a different window cycle.',
    InvalidOpening: 'The starting fluid stock is outside the storage limits.',
    InvalidPort: 'Connect the foundry ports for the selected fluid.',
    StaleTopology: 'Paste the build again: its fluid connections no longer match the machines.',
    UnresolvedCapacity: 'The fluid storage capacity is unknown for this build.',
    UnresolvedBoundary: 'Close the open pipe end, or include the whole pipe system in the paste.',
    ConflictingVolume: 'The fluid storage volumes disagree.',
    UnsupportedPath: 'This fluid path is unsupported.',
    UnsupportedRecipe: 'This fluid path uses an unsupported recipe.',
    InfeasibleQuota: 'The foundries and inserters cannot sustain this fluid rate.',
    SharedLanes: 'Give each copy its own belt lanes for this fluid setpoint.',
    Precision: 'Use a fluid rate with fewer decimal places.',
    Unsolved: 'Check could not balance fluid stock over the window cycle.',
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
    return { recipeNames: recipe_names, noQualityRecipes: no_quality_recipes, itemNames: data.getAllItemNames(), resourceNames: data.getAllResourceNames(), recipeVariants: recipe_variants, names: game_names, hiddenRecipes: hidden_recipes, craftingMachines: crafting_machines };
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
