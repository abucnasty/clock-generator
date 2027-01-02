/**
 * The assembly of a build from its entities where they stand: it runs the steps in their order (flows, speeds, ids), builds
 * each step's slice of the game data from `FactorioData`, and writes the five lists of the configuration from what the steps
 * give, in the configuration's own types. It also gives the research block, the questions, the notes, the counts of what is
 * read and what is not, and what the layout view can draw.
 *
 * It writes the fields that the Sidecar's export wrote, by the export's rules, with three changes: no `sidecar_version`,
 * no `pickup_warnings` (a refused pickup is its unsupported capture and a note), and no `sink.drop` or `output_belt`.
 * `writeOutputLines` writes the `output_lines` section from the output lines that a walk of the belts gives; no step calls it yet.
 */
import { sameItem, type ItemRef } from '../data/item-ref';
import type { FactorioData } from '../data/factorio-data-types';
import type { BuildEntity } from './build-entity';
import type { DecodedBlueprint } from './decode';
import { resolveInserterFilters } from './flows-helpers';
import type { ImportBuild, ImportInputs, ImportNote, ImportOutcome, ImportUnit } from './outcome';
import { productSections, removedEntities, selectedUnits, type TerminalProduct } from './parts';
import { sharedLanesOf } from './shared-lanes';
import { geometryOf } from './geometry';
import { worldOf } from './world';
import { byNumber, circuitCutSupply, geometryDataOf, labsRefused, unavailableProduct, wholeEdgesOfPaste, worldDataOf } from './assemble-data';
import { assemble, type Placed } from './assemble-build';
import { refusedBeltDrills } from './drill-belts';
import { partitionCircuitRecipesForCut, requesterBlockersForCut } from './section-questions';
import { sharedSupplyForCut } from './section-shared-supply';
import type { AssemblyMarks } from './stated-marks';

// ---------------------------------------------------------------- the import

/** A build, once more without the drills onto a belt that Check refuses in it: a paste must not end in a build that Check refuses for its drill */
const assembleForCheck: typeof assemble = (entities, inputs, data, placed, paste_notes, inserter_filters, blueprint, cut) => {
    const assembled = assemble(entities, inputs, data, placed, paste_notes, inserter_filters, blueprint, cut);
    const refused = "kind" in assembled ? [] : refusedBeltDrills(assembled.build, inputs.setpoint?.copies, inputs.lane_values);
    return refused.length === 0 ? assembled : assemble(entities, inputs, data, placed, paste_notes, inserter_filters, blueprint, cut, refused);
};

/** The entities of a build with what stands beside them, from a pasted blueprint or a saved build */
export interface BuildSource extends Pick<DecodedBlueprint, "version" | "tiles" | "circuit_wires"> { entities: readonly BuildEntity[] }

/** A build before any of it is calculated, but for the recipes that its prototypes fix or the user chose. `contextOf` in src/resolve/ makes it. */
export interface BuildContext extends Placed {
    source: BuildSource;
    entities: readonly BuildEntity[];
    /** The notes on the entities that are left out, and on the circuits */
    paste_notes: ImportNote[];
    recipe_choices: NonNullable<ImportBuild["circuit_recipe_choices"]>;
    /** Entity numbers of circuit-recipe machines whose stated `circuit_recipes` choice was accepted. */
    used_circuit_recipes: ReadonlySet<number>;
}

/** The chosen build (section, product, or whole) paired with the marks and walked lanes of the winning assembly run. */
export interface ChosenPart {
    build: ImportBuild;
    marks: AssemblyMarks;
    walked_stacks: ReadonlySet<string>;
    walked_items: ReadonlySet<string>;
}

/** The build of the whole blueprint, with what a cut and the lanes of a saved build read of it */
export type AssembledWhole = Exclude<ReturnType<typeof assemble>, { kind: "problem" }> & BuildContext & { inserter_filters: ReturnType<typeof resolveInserterFilters> };

/** The build of all that is in the blueprint, before a section is cut from it */
export function assembleWhole(context: BuildContext, inputs: ImportInputs, data: FactorioData): AssembledWhole | Extract<ImportOutcome, { kind: "problem" }> {
    const { source, entities, world, geometry, paste_notes, recipe_choices } = context;
    // the whole paste, before any cut: a selection cannot avoid the refusal
    if (labsRefused(world, geometry)) return { kind: "problem", problem: "labs" };
    const inserter_filters = resolveInserterFilters(entities, inputs.inserterFilters);
    const assembled = assembleForCheck(entities, inputs, data, context, paste_notes, inserter_filters, source);
    if ("kind" in assembled) return assembled;
    if (recipe_choices.length) assembled.build.circuit_recipe_choices = recipe_choices;
    return { ...assembled, ...context, inserter_filters };
}

/** The build of the section or the product that the inputs choose, else of the whole blueprint */
export function chosenPartOf(assembled: AssembledWhole, inputs: ImportInputs, data: FactorioData): ChosenPart | Extract<ImportOutcome, { kind: "problem" }> {
    const { build: whole, all_units, products, outside_feed_keys, geometry, lane_drops, settled, singleItemFeeders, drill_belts,
        marks: whole_marks, walked_stacks: whole_walked_stacks, walked_items: whole_walked_items,
        source: build_source, entities, world, paste_notes, inserter_filters } = assembled;
    // `lane_drops` is of the whole paste: a section no longer has what the others drop onto its lanes
    const withSharedLanes = (build: ImportBuild): ImportBuild => {
        const shared_lanes = sharedLanesOf(build, lane_drops, whole.paste_causes);
        return shared_lanes.length === 0 ? build : { ...build, shared_lanes };
    };
    const wholePart = (): ChosenPart => ({ build: withSharedLanes(whole), marks: whole_marks, walked_stacks: whole_walked_stacks, walked_items: whole_walked_items });
    const scope = inputs.product === undefined ? selectedUnits(whole, inputs.selection) : [];
    if (inputs.product === undefined && scope.length === 0) return wholePart();
    const answers: Record<string, ItemRef> = {};
    for (const line of whole.layout.lines) {
        const belt = whole.belts.find(b => b.id === line.belt);
        for (const [index, lane] of (belt?.lanes ?? []).entries()) {
            const number = line.lane_lines?.[index];
            if (number !== undefined && lane.ingredient !== null) answers[`lane-item:${line.first}:${number}`] = lane.ingredient;
        }
    }
    const requested = inputs.product === undefined && inputs.selection !== undefined && inputs.selection.length > 0
        ? new Set(inputs.selection)
        : undefined;
    const assembleCut = (kept: ImportUnit[], product?: ItemRef, discovering_products = false) => {
        const { blocking: missing_circuit_recipes, removed_entities: extra_removed } = partitionCircuitRecipesForCut({
            missing: whole.missing_circuit_recipes ?? [],
            kept, requested, whole, entities, world, geometry, flows: assembled.flows, data,
        });
        const removed = new Set([...removedEntities(all_units, kept), ...extra_removed]);
        const removed_belt_pieces = new Set<number>();
        for (const { inserter, source, sink } of geometry.ends) {
            if (!removed.has(inserter)) continue;
            if (source?.target === "belt") removed_belt_pieces.add(source.entity_number);
            if (sink?.target === "belt") removed_belt_pieces.add(sink.entity_number);
        }
        const cut_entities = entities.filter(e => !removed.has(e.entity_number));
        const selected_inserters = new Set(kept.flatMap(u => u.inserters));
        const cut_world = worldOf(cut_entities, worldDataOf(data));
        // what the cut removed still puts its items on the belts
        const placed = { world: cut_world, geometry: geometryOf(cut_world, cut_entities, geometryDataOf(data), geometry.landings) };
        const cut_result = assembleForCheck(cut_entities, {
            ...inputs, answers: { ...answers, ...inputs.answers }, product,
            ...(product !== undefined && { setpoint: { ...inputs.setpoint, item: product } }),
        }, data, placed, paste_notes.filter(note => !removed.has(note.entity_number)), inserter_filters, build_source, {
            removed, removed_belt_pieces, whole_fluid: whole.fluid_topology, selected_inserters, outside_feed_keys, settled, singleItemFeeders, drill_belts, discovering_products,
            feed_conflicts: new Map(whole.questions.flatMap(q => q.feed_conflict === undefined ? [] : [[q.key, q.feed_conflict] as const])),
            supply_items: circuitCutSupply(whole, selected_inserters, removed, answers, inputs.answers),
            requester_blockers: new Map(whole.requester_blockers?.map(blocker => [blocker.entity_number, blocker])),
            belt_places: new Map(whole.layout.lines.map(l => [l.first, l.place])),
            drill_places: new Map(whole.layout.drills.map(d => [d.entity_number, d.place])),
            ...wholeEdgesOfPaste(world),
        });
        if ("kind" in cut_result) return cut_result;
        const shared_supply = sharedSupplyForCut({
            kept, removed, cut_lanes: cut_result.build.selection!.lanes, entities, world, geometry, flows: assembled.flows, inserter_filters, data,
        });
        const requester_blockers = requesterBlockersForCut({
            blockers: cut_result.build.requester_blockers ?? [],
            kept, requested, whole, entities, world, geometry, flows: assembled.flows, data,
        });
        return { ...cut_result, missing_circuit_recipes, requester_blockers, removed, shared_supply };
    };
    // The cut is given the whole paste's lane items as answers, so a lane the import filled reads as answered there. It is
    // marked as filled again, or the page would lock an item the user never chose.
    const filled_in_whole = new Map(whole.layout.lines.map(line => [line.first, line.filled_lanes ?? []]));
    const withFilledLanes = (layout: ImportBuild["layout"]): ImportBuild["layout"] => ({
        ...layout,
        lines: layout.lines.map(line => {
            const filled_lanes = ([1, 2] as const).filter(lane => line.filled_lanes?.includes(lane) === true
                || (line.belt !== null && filled_in_whole.get(line.first)?.includes(lane) === true));
            return filled_lanes.length === 0 ? line : { ...line, filled_lanes };
        }),
    });
    const cutReply = (cut: Exclude<ReturnType<typeof assembleCut>, { kind: "problem" }>, kept: ImportUnit[], choices: ImportBuild["products"], product?: ItemRef): ChosenPart => {
        const { requester_blockers: _cut_req, missing_circuit_recipes: _cut_missing, ...cut_build } = cut.build;
        void [_cut_req, _cut_missing];
        return {
            build: withSharedLanes({
                ...cut_build,
                layout: withFilledLanes(cut.build.layout),
                paste_causes: whole.paste_causes,
                units: whole.units, parts: whole.parts, products: choices,
                ...(whole.circuit_recipe_choices && { circuit_recipe_choices: whole.circuit_recipe_choices }),
                ...(cut.missing_circuit_recipes.length > 0 && { missing_circuit_recipes: cut.missing_circuit_recipes }),
                ...(cut.requester_blockers.length > 0 && { requester_blockers: cut.requester_blockers }),
                ...(cut.shared_supply.length > 0 && { shared_supply: cut.shared_supply }),
                selection: {
                    ...(product !== undefined && { product }),
                    units: kept.map(u => u.key), parts: [...new Set(kept.map(u => u.part))].sort(byNumber), lanes: cut.build.selection!.lanes,
                },
                removed_entities: [...cut.removed].sort(byNumber),
                whole: {
                    machines: whole.machines, drills: whole.drills, inserters: whole.inserters, belts: whole.belts, chests: whole.chests, layout: whole.layout, entities: whole.entities,
                    paste_causes: whole.paste_causes,
                    ...(whole.ground_inserters && { ground_inserters: whole.ground_inserters }),
                    output_lines: whole.output_lines, output_lines_item: whole.output_lines_item,
                    ...(whole.unsourced_chests && { unsourced_chests: whole.unsourced_chests }),
                    ...(whole.fluid_topology && { fluid_topology: whole.fluid_topology }),
                    ...(whole.missing_circuit_recipes && { missing_circuit_recipes: whole.missing_circuit_recipes }),
                },
            }),
            marks: cut.marks,
            walked_stacks: cut.walked_stacks,
            walked_items: cut.walked_items,
        };
    };

    const chooseProduct = (item: ItemRef | undefined, candidates: TerminalProduct[], pending: ChosenPart, units: ImportUnit[]): ChosenPart | Extract<ImportOutcome, { kind: "problem" }> => {
        const product = candidates.find(candidate => sameItem(candidate.item, item));
        const choice = pending.build.products?.find(candidate => sameItem(candidate.item, product?.item));
        if (product === undefined || choice === undefined || choice.units.length === 0) return pending;
        const kept = units.filter(unit => choice.units.includes(unit.key));
        const picked = assembleCut(kept, product.item);
        if ("kind" in picked) return picked;
        const unavailable = unavailableProduct(product, picked);
        if (unavailable !== undefined) {
            choice.unavailable = unavailable;
            return pending;
        }
        return cutReply(picked, kept, pending.build.products, product.item);
    };
    if (inputs.product !== undefined) return chooseProduct(inputs.product, products, wholePart(), all_units);

    const discovery = assembleCut(scope, undefined, true);
    if ("kind" in discovery) return discovery;
    if (discovery.build.machines.length === 0) return wholePart();
    const choices = productSections(discovery.products, scope);
    if (discovery.build.suggested_target !== null || choices.length <= 1) {
        const ordinary = assembleCut(scope);
        if ("kind" in ordinary) return ordinary;
        return cutReply(ordinary, scope, choices.length > 1 ? undefined : choices);
    }

    const pending = cutReply(discovery, scope, choices);
    return chooseProduct(inputs.sectionProduct, discovery.products, pending, scope);
}
