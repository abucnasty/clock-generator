import { ItemSet, sameItem } from "../data/item-ref";
import { type ItemRef } from "../data/item-ref";
import { Config, BeltConfig, ChestConfig, InserterConfig, MachineConfiguration, MiningDrillConfig } from './schema';
import { FactorioDataService } from '../data/factorio-data-service';
import { machinePlacesResults } from './machine-prototype';
import { InserterCoverageError, InserterCoverageIssue, InserterFixOption } from './errors';
import { filtersExclude } from './inserter-filters';
import { assertInsertersInScope } from './inserter-scope';
import { chestAcceptsItem, deriveOutputTransfers, outputInserterAcceptsItem, recipeForItemTransfers } from './output-transfer';
import { fuelReachesMachine, machineFuelOf } from './supplied-fuel';
import { filterRowsOf, infinityBeltVerdict } from './belt-buffer';
import { chestAsModelled } from './modelled-chest';
import { refusalOfFluidSetpoint } from './setpoint-check';
import { reasonString } from './setpoint-refusal';
export { chestAcceptsItem } from './output-transfer';
export { filtersExclude } from './inserter-filters';

// ============================================================================
// Item-source coverage helpers
// ============================================================================

function beltCoversItem(belt: BeltConfig, itemName: ItemRef): boolean {
    return belt.lanes.some((lane) => sameItem(lane.ingredient, itemName));
}

/**
 * Whether a chest can give the item. A car, a tank, a cargo wagon or a rocket silo holds mixed items, put in by the build
 * or there from the start, so it can give any item; what it gives is checked when the build is simulated.
 */
function chestSuppliesItem(chest: ChestConfig, itemName: ItemRef): boolean {
    if (chest.type === 'buffer-chest') {
        return sameItem(chest.item_filter, itemName);
    }
    if (chest.type === 'infinity-chest') {
        return filterRowsOf(chest).some((f) => sameItem(f.item_name, itemName) && f.request_count > 0);
    }
    return true;
}

/** Whether a chest names the item: its filter, its supply, or for a chest of mixed items its contents or slot filters */
function chestNamesItem(chest: ChestConfig, itemName: ItemRef): boolean {
    if (chest.type === 'buffer-chest' || chest.type === 'infinity-chest') {
        return chestSuppliesItem(chest, itemName);
    }
    const slot_filters = 'slot_filters' in chest ? chest.slot_filters ?? [] : [];
    return (chest.contents ?? []).some(content => sameItem(content.item, itemName)) || slot_filters.some(filter => sameItem(filter.item, itemName));
}

/** Returns true if this inserter carries `itemName` into machine `machineId`. */
function inserterCoversInputItem(
    inserter: InserterConfig,
    machineId: number,
    itemName: ItemRef,
    belts: BeltConfig[],
    chests: ChestConfig[],
    machines: MachineConfiguration[],
): boolean {
    if (inserter.sink.type !== 'machine' || inserter.sink.id !== machineId) {
        return false;
    }
    // If the inserter has explicit filters that exclude this item, it doesn't cover it
    if (filtersExclude(inserter, itemName)) {
        return false;
    }
    const source = inserter.source;
    if (source.type === 'belt') {
        const belt = belts.find((b) => b.id === source.id);
        return belt !== undefined && beltCoversItem(belt, itemName);
    }
    if (source.type === 'chest') {
        const chest = chests.find((c) => c.id === source.id);
        return chest !== undefined && chestSuppliesItem(chest, itemName);
    }
    if (source.type === 'machine') {
        // A machine→machine inserter covers the item if the source machine's
        // recipe actually produces it.
        const sourceMachine = machines.find((m) => m.id === source.id);
        if (!sourceMachine) return false;
        try {
            const sourceRecipe = recipeForItemTransfers(sourceMachine.recipe);
            return sourceRecipe.results.some((r) => sameItem(r.name, itemName));
        } catch {
            return false;
        }
    }
    return false;
}

/** Returns true if this drill directly feeds `itemName` into machine `machineId`. */
function drillCoversInputItem(
    drill: MiningDrillConfig,
    machineId: number,
    itemName: ItemRef,
): boolean {
    return drill.target.type === 'machine' && drill.target.id === machineId && sameItem(drill.mined_item_name, itemName);
}

/** Returns true if this inserter carries `itemName` out of machine `machineId`. */
function inserterCoversOutputItem(
    inserter: InserterConfig,
    machineId: number,
    itemName: ItemRef,
    config: Config,
): boolean {
    if (inserter.source.type !== 'machine' || inserter.source.id !== machineId) {
        return false;
    }
    if (filtersExclude(inserter, itemName)) {
        return false;
    }
    const source = config.machines.find(machine => machine.id === machineId);
    if (source !== undefined && machinePlacesResults(source)) return outputInserterAcceptsItem(inserter, itemName, config) === true;
    // Keep ordinary-source compatibility in this slice; its legacy machine/belt sink check is a separate concern.
    if (inserter.sink.type !== 'chest') return true;
    const chest = config.chests?.find(chest => chest.id === inserter.sink.id);
    return chest !== undefined && chestAcceptsItem(chestAsModelled(config, chest), itemName);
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
function coverageForMachines(config: Config, checkedMachines: MachineConfiguration[]): InserterCoverageIssue[] {
    if (!FactorioDataService.isAvailable()) {
        return [];
    }

    const issues: InserterCoverageIssue[] = [];
    const belts = config.belts;
    // an infinity chest that keeps what a belt pickup gives it is a chest of that item (modelled-chest.ts)
    const chests = (config.chests ?? []).map(chest => chestAsModelled(config, chest));
    const machines = config.machines;
    const outputTransfers = new Map(deriveOutputTransfers(config).filter(summary => summary.source.type === 'machine').map(summary => [summary.source.id, summary]));

    for (const machine of checkedMachines) {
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
        const inputItemNames = recipe.ingredients.map((ingredient) => ingredient.name);
        const fuelItem = machineFuelOf(machine, config);
        if (fuelItem) inputItemNames.push(fuelItem);
        for (const itemName of new ItemSet(inputItemNames)) {
            const covered = sameItem(itemName, fuelItem) ? fuelReachesMachine(config, machine.id, itemName) :
                config.inserters.some((ins) =>
                    inserterCoversInputItem(ins, machine.id, itemName, belts, chests, machines),
                ) ||
                drills.some((drill) => drillCoversInputItem(drill, machine.id, itemName)) ||
                machines.some(source => source.result_target?.type === 'machine' && source.result_target.id === machine.id
                    && recipeForItemTransfers(source.recipe).results.some(result => sameItem(result.name, itemName)));

            if (!covered) {
                const fixOptions: InserterFixOption[] = [];
                const blocked = config.inserters.filter(ins => filtersExclude(ins, itemName)
                    && inserterCoversInputItem({ ...ins, filters: undefined }, machine.id, itemName, belts, chests, machines));
                blocked.forEach(ins => fixOptions.push({ type: 'review_filters', inserter_id: ins.id ?? config.inserters.indexOf(ins) + 1, item_name: itemName }));
                const alreadyConnected = (type: 'machine' | 'belt' | 'chest', id: number) => blocked.some(ins => ins.source.type === type && ins.source.id === id);
                for (const belt of belts) {
                    if (beltCoversItem(belt, itemName) && !alreadyConnected('belt', belt.id))
                        fixOptions.push({ type: 'existing_connection', endpoint_type: 'belt', endpoint_id: belt.id, item_name: itemName });
                }
                for (const chest of chests) {
                    if (chestNamesItem(chest, itemName) && !alreadyConnected('chest', chest.id))
                        fixOptions.push({ type: 'existing_connection', endpoint_type: 'chest', endpoint_id: chest.id, item_name: itemName });
                }

                // Highest-priority fix: if another machine in the config
                // already produces this ingredient, prefer a machine→machine inserter.
                for (const other of config.machines) {
                    if (other.id === machine.id || alreadyConnected('machine', other.id)) continue;
                    let otherRecipe;
                    try {
                        otherRecipe = recipeForItemTransfers(other.recipe);
                    } catch {
                        continue;
                    }
                    if (otherRecipe.results.some((r) => sameItem(r.name, itemName))) {
                        fixOptions.push({
                            type: 'machine_to_machine',
                            source_machine_id: other.id,
                            item_name: itemName,
                        });
                    }
                }

                // Next: put the item on the empty lane of a belt that already
                // feeds this machine.
                for (const belt of belts) {
                    const feedsMachine = config.inserters.some(
                        (ins) =>
                            ins.source.type === 'belt' &&
                            ins.source.id === belt.id &&
                            ins.sink.type === 'machine' &&
                            ins.sink.id === machine.id &&
                            !filtersExclude(ins, itemName),
                    );
                    if (feedsMachine && belt.lanes.some(lane => lane.ingredient === null) && !beltCoversItem(belt, itemName)) {
                        fixOptions.push({
                            type: 'fill_empty_lane',
                            belt_id: belt.id,
                            item_name: itemName,
                        });
                    }
                }

                fixOptions.push({ type: 'new_belt', item_name: itemName });
                fixOptions.push({ type: 'infinity_chest', item_name: itemName });

                issues.push({
                    kind: 'missing_input_inserter',
                    machine_id: machine.id,
                    recipe: machine.recipe,
                    item_name: itemName,
                    ...(sameItem(itemName, fuelItem) && { is_fuel: true }),
                    fix_options: fixOptions,
                });
            }
        }

        // ── Output results ───────────────────────────────────────────────────
        const handling = outputTransfers.get(machine.id);
        for (const result of recipe.results) {
            const itemName = result.name;
            const covered = machinePlacesResults(machine)
                ? handling?.results.find(result => sameItem(result.item_name, itemName))?.coverage === 'covered'
                : config.inserters.some(inserter => inserterCoversOutputItem(inserter, machine.id, itemName, config));

            if (!covered) {
                const fixOptions: InserterFixOption[] = [];
                const blocked = config.inserters.filter(ins => filtersExclude(ins, itemName)
                    && inserterCoversOutputItem({ ...ins, filters: undefined }, machine.id, itemName, config));
                blocked.forEach(ins => fixOptions.push({ type: 'review_filters', inserter_id: ins.id ?? config.inserters.indexOf(ins) + 1, item_name: itemName }));
                const alreadyConnected = (type: 'machine' | 'belt' | 'chest', id: number) => blocked.some(ins => ins.sink.type === type && ins.sink.id === id);
                for (const belt of belts) {
                    if (beltCoversItem(belt, itemName) && !alreadyConnected('belt', belt.id))
                        fixOptions.push({ type: 'existing_connection', endpoint_type: 'belt', endpoint_id: belt.id, item_name: itemName });
                }
                for (const chest of chests) {
                    if (chestAcceptsItem(chest, itemName) && !alreadyConnected('chest', chest.id))
                        fixOptions.push({ type: 'existing_connection', endpoint_type: 'chest', endpoint_id: chest.id, item_name: itemName });
                }
                for (const other of machines) {
                    if (other.id === machine.id || alreadyConnected('machine', other.id)) continue;
                    try {
                        const needs = recipeForItemTransfers(other.recipe).ingredients.some(item => sameItem(item.name, itemName));
                        if (needs || sameItem(machineFuelOf(other, config), itemName))
                            fixOptions.push({ type: 'existing_connection', endpoint_type: 'machine', endpoint_id: other.id, item_name: itemName });
                    } catch { /* Unknown recipes cannot be offered as destinations. */ }
                }
                issues.push({
                    kind: 'missing_output_inserter',
                    machine_id: machine.id,
                    recipe: machine.recipe,
                    item_name: itemName,
                    fix_options: [
                        ...fixOptions,
                        { type: 'new_belt', item_name: itemName },
                        { type: 'infinity_chest', item_name: itemName },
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
        const nextCatalog = JSON.stringify({
            machines: config.machines.map(machine => {
                const fuel = machineFuelOf(machine, config);
                return [machine.id, machine.recipe, machine.prototype, fuel, machine.result_target, fuel && fuelReachesMachine(config, machine.id, fuel)];
            }),
            belts: config.belts.map(({ id, lanes }) => [id, lanes.map(lane => [lane.ingredient, lane.stack_size])]),
            chests: config.chests?.map(chest => [chest.id, chest.type, 'quality' in chest ? chest.quality : undefined, chest.type === 'buffer-chest' ? chest.item_filter
                : chest.type === 'infinity-chest' ? [chest.remove_unfiltered_items ?? false, ...filterRowsOf(chest).map(filter => [filter.item_name, filter.request_count > 0]), infinityBeltVerdict(config, chest)]
                    : [chest.contents ?? [], 'slot_filters' in chest ? chest.slot_filters ?? [] : []]]),
        });
        if (catalog !== nextCatalog) { cached.clear(); catalog = nextCatalog; }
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
