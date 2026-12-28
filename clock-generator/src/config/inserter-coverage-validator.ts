import { ItemSet, sameItem } from "../data/item-ref";
import { type ItemRef } from "../data/item-ref";
import { Config, BeltConfig, ChestConfig } from './schema';
import { InserterConfig, MachineConfiguration, MiningDrillConfig } from "./schema-entities";
import { FactorioDataService } from '../data/factorio-data-service';
import { machinePlacesResults } from './machine-prototype';
import { InserterCoverageError, InserterCoverageIssue, InserterFixOption } from './errors';
import { filtersExclude } from './inserter-filters';
import { assertInsertersInScope } from './inserter-scope';
import { chestAcceptsItem } from './chest-acceptance';
import { deriveOutputTransfers, outputInserterAcceptsItem, recipeForItemTransfers } from './output-transfer';
import { fuelReachesMachine, machineFuelOf } from './supplied-fuel';
import { filterRowsOf, infinityBeltVerdict } from './belt-buffer';
import { chestAsModelled } from './modelled-chest';
import { refusalOfFluidSetpoint } from './setpoint-check';
import { reasonString } from './setpoint-refusal';
import { unknownRecipeMachines } from './unknown-recipe';

// ============================================================================
// Item-source coverage helpers
// ============================================================================

function beltCoversItem(belt: BeltConfig, item_name: ItemRef): boolean {
    return belt.lanes.some((lane) => sameItem(lane.ingredient, item_name));
}

/**
 * Whether a chest can give the item. A car, a tank, a cargo wagon or a rocket silo holds mixed items, put in by the build
 * or there from the start, so it can give any item; what it gives is checked when the build is simulated.
 */
function chestSuppliesItem(chest: ChestConfig, item_name: ItemRef): boolean {
    if (chest.type === 'buffer-chest') {
        return sameItem(chest.item_filter, item_name);
    }
    if (chest.type === 'infinity-chest') {
        return filterRowsOf(chest).some((f) => sameItem(f.item_name, item_name) && f.request_count > 0);
    }
    return true;
}

/** Whether a chest names the item: its filter, its supply, or for a chest of mixed items its contents or slot filters */
function chestNamesItem(chest: ChestConfig, item_name: ItemRef): boolean {
    if (chest.type === 'buffer-chest' || chest.type === 'infinity-chest') {
        return chestSuppliesItem(chest, item_name);
    }
    const slot_filters = 'slot_filters' in chest ? chest.slot_filters ?? [] : [];
    return (chest.contents ?? []).some(content => sameItem(content.item, item_name)) || slot_filters.some(filter => sameItem(filter.item, item_name));
}

/** Returns true if this inserter carries `itemName` into machine `machineId`. */
function inserterCoversInputItem(
    inserter: InserterConfig,
    machine_id: number,
    item_name: ItemRef,
    belts: BeltConfig[],
    chests: ChestConfig[],
    machines: MachineConfiguration[],
): boolean {
    if (inserter.sink.type !== 'machine' || inserter.sink.id !== machine_id) {
        return false;
    }
    // If the inserter has explicit filters that exclude this item, it doesn't cover it
    if (filtersExclude(inserter, item_name)) {
        return false;
    }
    const source = inserter.source;
    if (source.type === 'belt') {
        const belt = belts.find((b) => b.id === source.id);
        return belt !== undefined && beltCoversItem(belt, item_name);
    }
    if (source.type === 'chest') {
        const chest = chests.find((c) => c.id === source.id);
        return chest !== undefined && chestSuppliesItem(chest, item_name);
    }
    if (source.type === 'machine') {
        // A machine→machine inserter covers the item if the source machine's
        // recipe actually produces it.
        const source_machine = machines.find((m) => m.id === source.id);
        if (!source_machine) return false;
        try {
            const source_recipe = recipeForItemTransfers(source_machine.recipe);
            return source_recipe.results.some((r) => sameItem(r.name, item_name));
        } catch {
            return false;
        }
    }
    return false;
}

/**
 * Whether a machine with an unknown recipe may put the item into a machine, itself or through chests. What it makes is not
 * known until its recipe is, so the item is not reported as missing: the unknown recipe is the one problem.
 */
function unknownRecipeMayGive(config: Config, unknown: ReadonlySet<number>, type: 'machine' | 'chest', id: number, item_name: ItemRef, visited = new Set<number>()): boolean {
    if (unknown.size === 0) return false;
    return config.machines.some(source => unknown.has(source.id) && source.result_target?.type === type && source.result_target.id === id)
        || config.inserters.some(({ source, sink, ...inserter }) => {
            if (sink.type !== type || sink.id !== id || filtersExclude(inserter, item_name)) return false;
            if (source.type === 'machine') return unknown.has(source.id);
            if (source.type !== 'chest' || visited.has(source.id)) return false;
            visited.add(source.id);
            return unknownRecipeMayGive(config, unknown, 'chest', source.id, item_name, visited);
        });
}

/** Whether a machine with an unknown recipe may take the item out of a machine that places its results itself */
function unknownRecipeMayTake(config: Config, unknown: ReadonlySet<number>, machine: MachineConfiguration, item_name: ItemRef): boolean {
    return (machine.result_target?.type === 'machine' && unknown.has(machine.result_target.id))
        || config.inserters.some(inserter => inserter.source.type === 'machine' && inserter.source.id === machine.id
            && inserter.sink.type === 'machine' && unknown.has(inserter.sink.id) && !filtersExclude(inserter, item_name));
}

/** Returns true if this drill directly feeds `itemName` into machine `machineId`. */
function drillCoversInputItem(
    drill: MiningDrillConfig,
    machine_id: number,
    item_name: ItemRef,
): boolean {
    return drill.target.type === 'machine' && drill.target.id === machine_id && sameItem(drill.mined_item_name, item_name);
}

/** Returns true if this inserter carries `itemName` out of machine `machineId`. */
function inserterCoversOutputItem(
    inserter: InserterConfig,
    machine_id: number,
    item_name: ItemRef,
    config: Config,
): boolean {
    if (inserter.source.type !== 'machine' || inserter.source.id !== machine_id) {
        return false;
    }
    if (filtersExclude(inserter, item_name)) {
        return false;
    }
    const source = config.machines.find(machine => machine.id === machine_id);
    if (source !== undefined && machinePlacesResults(source)) return outputInserterAcceptsItem(inserter, item_name, config) === true;
    // Keep ordinary-source compatibility in this slice; its legacy machine/belt sink check is a separate concern.
    if (inserter.sink.type !== 'chest') return true;
    const chest = config.chests?.find(chest => chest.id === inserter.sink.id);
    return chest !== undefined && chestAcceptsItem(chestAsModelled(config, chest), item_name);
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Validates that every machine ingredient, burner fuel and output item in the config has at
 * least one inserter covering it.
 *
 * Each missing ingredient/output produces a separate `InserterCoverageIssue`
 * — the loop never returns early so ALL missing items are reported.
 *
 * Returns an empty array while the game data cannot be read, so this is safe to call from the browser before the data
 * is loaded. In Node the data is read on first use, here too: a check that comes first is not skipped.
 */
function coverageForMachines(config: Config, checked_machines: MachineConfiguration[]): InserterCoverageIssue[] {
    if (!FactorioDataService.isAvailable()) {
        return [];
    }

    const issues: InserterCoverageIssue[] = [];
    const belts = config.belts;
    // an infinity chest that keeps what a belt pickup gives it is a chest of that item (modelled-chest.ts)
    const chests = (config.chests ?? []).map(chest => chestAsModelled(config, chest));
    const machines = config.machines;
    const output_transfers = new Map(deriveOutputTransfers(config).filter(summary => summary.source.type === 'machine').map(summary => [summary.source.id, summary]));

    const unknown = new Set(unknownRecipeMachines(config).map(machine => machine.machine_id));

    for (const machine of checked_machines) {
        let recipe;
        try {
            recipe = recipeForItemTransfers(machine.recipe);
        } catch {
            // Recipe not found in data — skip this machine
            continue;
        }

        // ── Input ingredients ────────────────────────────────────────────────
        const drills = config.drills?.configs ?? [];
        // A burner machine also needs its fuel inserted: the one it names, else the first the build supplies (supplied-fuel.ts)
        const input_item_names = recipe.ingredients.map((ingredient) => ingredient.name);
        const fuel_item = machineFuelOf(machine, config);
        if (fuel_item) input_item_names.push(fuel_item);
        for (const item_name of new ItemSet(input_item_names)) {
            const covered = unknownRecipeMayGive(config, unknown, 'machine', machine.id, item_name) || (sameItem(item_name, fuel_item) ? fuelReachesMachine(config, machine.id, item_name) :
                config.inserters.some((ins) =>
                    inserterCoversInputItem(ins, machine.id, item_name, belts, chests, machines),
                ) ||
                drills.some((drill) => drillCoversInputItem(drill, machine.id, item_name)) ||
                machines.some(source => source.result_target?.type === 'machine' && source.result_target.id === machine.id
                    && recipeForItemTransfers(source.recipe).results.some(result => sameItem(result.name, item_name))));

            if (!covered) {
                const fix_options: InserterFixOption[] = [];
                const blocked = config.inserters.filter(ins => filtersExclude(ins, item_name)
                    && inserterCoversInputItem({ ...ins, filters: undefined }, machine.id, item_name, belts, chests, machines));
                blocked.forEach(ins => fix_options.push({ type: 'review_filters', inserter_id: ins.id ?? config.inserters.indexOf(ins) + 1, item_name }));
                const alreadyConnected = (type: 'machine' | 'belt' | 'chest', id: number) => blocked.some(ins => ins.source.type === type && ins.source.id === id);
                for (const belt of belts) {
                    if (beltCoversItem(belt, item_name) && !alreadyConnected('belt', belt.id))
                        fix_options.push({ type: 'existing_connection', endpoint_type: 'belt', endpoint_id: belt.id, item_name });
                }
                for (const chest of chests) {
                    if (chestNamesItem(chest, item_name) && !alreadyConnected('chest', chest.id))
                        fix_options.push({ type: 'existing_connection', endpoint_type: 'chest', endpoint_id: chest.id, item_name });
                }

                // Highest-priority fix: if another machine in the config
                // already produces this ingredient, prefer a machine→machine inserter.
                for (const other of config.machines) {
                    if (other.id === machine.id || alreadyConnected('machine', other.id)) continue;
                    let other_recipe;
                    try {
                        other_recipe = recipeForItemTransfers(other.recipe);
                    } catch {
                        continue;
                    }
                    if (other_recipe.results.some((r) => sameItem(r.name, item_name))) {
                        fix_options.push({
                            type: 'machine_to_machine',
                            source_machine_id: other.id,
                            item_name,
                        });
                    }
                }

                // Next: put the item on the empty lane of a belt that already
                // feeds this machine.
                for (const belt of belts) {
                    const feeds_machine = config.inserters.some(
                        (ins) =>
                            ins.source.type === 'belt' &&
                            ins.source.id === belt.id &&
                            ins.sink.type === 'machine' &&
                            ins.sink.id === machine.id &&
                            !filtersExclude(ins, item_name),
                    );
                    if (feeds_machine && belt.lanes.some(lane => lane.ingredient === null) && !beltCoversItem(belt, item_name)) {
                        fix_options.push({
                            type: 'fill_empty_lane',
                            belt_id: belt.id,
                            item_name,
                        });
                    }
                }

                fix_options.push({ type: 'new_belt', item_name });
                fix_options.push({ type: 'infinity_chest', item_name });

                issues.push({
                    kind: 'missing_input_inserter',
                    machine_id: machine.id,
                    recipe: machine.recipe,
                    item_name,
                    ...(sameItem(item_name, fuel_item) && { is_fuel: true }),
                    fix_options,
                });
            }
        }

        // ── Output results ───────────────────────────────────────────────────
        const handling = output_transfers.get(machine.id);
        for (const result of recipe.results) {
            const item_name = result.name;
            const covered = machinePlacesResults(machine)
                ? handling?.results.find(result => sameItem(result.item_name, item_name))?.coverage === 'covered' || unknownRecipeMayTake(config, unknown, machine, item_name)
                : config.inserters.some(inserter => inserterCoversOutputItem(inserter, machine.id, item_name, config));

            if (!covered) {
                const fix_options: InserterFixOption[] = [];
                const blocked = config.inserters.filter(ins => filtersExclude(ins, item_name)
                    && inserterCoversOutputItem({ ...ins, filters: undefined }, machine.id, item_name, config));
                blocked.forEach(ins => fix_options.push({ type: 'review_filters', inserter_id: ins.id ?? config.inserters.indexOf(ins) + 1, item_name }));
                const alreadyConnected = (type: 'machine' | 'belt' | 'chest', id: number) => blocked.some(ins => ins.sink.type === type && ins.sink.id === id);
                for (const belt of belts) {
                    if (beltCoversItem(belt, item_name) && !alreadyConnected('belt', belt.id))
                        fix_options.push({ type: 'existing_connection', endpoint_type: 'belt', endpoint_id: belt.id, item_name });
                }
                for (const chest of chests) {
                    if (chestAcceptsItem(chest, item_name) && !alreadyConnected('chest', chest.id))
                        fix_options.push({ type: 'existing_connection', endpoint_type: 'chest', endpoint_id: chest.id, item_name });
                }
                for (const other of machines) {
                    if (other.id === machine.id || alreadyConnected('machine', other.id)) continue;
                    try {
                        const needs = recipeForItemTransfers(other.recipe).ingredients.some(item => sameItem(item.name, item_name));
                        if (needs || sameItem(machineFuelOf(other, config), item_name))
                            fix_options.push({ type: 'existing_connection', endpoint_type: 'machine', endpoint_id: other.id, item_name });
                    } catch { /* Unknown recipes cannot be offered as destinations. */ }
                }
                issues.push({
                    kind: 'missing_output_inserter',
                    machine_id: machine.id,
                    recipe: machine.recipe,
                    item_name,
                    fix_options: [
                        ...fix_options,
                        { type: 'new_belt', item_name },
                        { type: 'infinity_chest', item_name },
                    ],
                });
            }
        }
    }

    return issues;
}

/** A full, uncached check for generation and other independent callers. */
export function validateInserterCoverage(config: Config): InserterCoverageIssue[] {
    return coverageForMachines(config, config.machines);
}

/**
 * The live editor reuses each machine's result until its routes or available item sources change.
 * Keep this cache scoped to one worker and replace it each call, so removed machines do not accumulate.
 */
export function createInserterCoverageValidator(): (config: Config) => InserterCoverageIssue[] {
    let catalog = '';
    let cached = new Map<number, { key: string; issues: InserterCoverageIssue[] }>();
    return config => {
        if (!FactorioDataService.isAvailable()) return [];
        // a machine's fuel follows from what the build supplies to it (supplied-fuel.ts), so the catalog holds the fuel it burns
        const next_catalog = JSON.stringify({
            machines: config.machines.map(machine => {
                const fuel = machineFuelOf(machine, config);
                return [machine.id, machine.recipe, machine.prototype, fuel, machine.result_target, fuel && fuelReachesMachine(config, machine.id, fuel)];
            }),
            belts: config.belts.map(({ id, lanes }) => [id, lanes.map(lane => [lane.ingredient, lane.stack_size])]),
            chests: config.chests?.map(chest => [chest.id, chest.type, 'quality' in chest ? chest.quality : undefined, chest.type === 'buffer-chest' ? chest.item_filter
                : chest.type === 'infinity-chest' ? [chest.remove_unfiltered_items ?? false, ...filterRowsOf(chest).map(filter => [filter.item_name, filter.request_count > 0]), infinityBeltVerdict(config, chest)]
                    : [chest.contents ?? [], 'slot_filters' in chest ? chest.slot_filters ?? [] : []]]),
        });
        if (catalog !== next_catalog) { cached.clear(); catalog = next_catalog; }
        const routes = new Map<number, unknown[]>();
        config.inserters.forEach((inserter, index) => {
            const route = [inserter.id ?? index + 1, inserter.source.type, inserter.source.id, inserter.sink.type, inserter.sink.id, inserter.filters, inserter.filter_mode, inserter.sink.type === 'belt' ? inserter.sink.drop : undefined];
            const ids = new Set<number>();
            if (inserter.source.type === 'machine') ids.add(inserter.source.id);
            if (inserter.sink.type === 'machine') ids.add(inserter.sink.id);
            for (const id of ids) {
                const own = routes.get(id) ?? [];
                own.push(route);
                routes.set(id, own);
            }
        });
        const drills = new Map<number, ItemRef[]>();
        for (const drill of config.drills?.configs ?? []) {
            if (drill.target.type !== 'machine') continue;
            const own = drills.get(drill.target.id) ?? [];
            own.push(drill.mined_item_name);
            drills.set(drill.target.id, own);
        }
        const next = new Map<number, { key: string; issues: InserterCoverageIssue[] }>();
        const issues: InserterCoverageIssue[] = [];
        for (const machine of config.machines) {
            const key = JSON.stringify([routes.get(machine.id), drills.get(machine.id)]);
            const previous = cached.get(machine.id);
            const result = previous?.key === key ? previous : { key, issues: coverageForMachines(config, [machine]) };
            next.set(machine.id, result);
            issues.push(...result.issues);
        }
        cached = next;
        return issues;
    };
}

/**
 * Throws an `InserterCoverageError` if any inserter coverage issues are found.
 * Intended to be called at the start of blueprint generation.
 */
export function assertInserterCoverage(config: Config): void {
    if (FactorioDataService.isAvailable()) {
        const fluid_refusal = refusalOfFluidSetpoint(config.setpoint.item, config.setpoint.counts,
            config.machines.map(machine => machine.recipe.name), config.fluid_topology);
        if (fluid_refusal !== null) throw new Error(reasonString(fluid_refusal));
    }
    assertInsertersInScope(config);
    const issues = validateInserterCoverage(config);
    if (issues.length > 0) {
        throw new InserterCoverageError(issues);
    }
}
