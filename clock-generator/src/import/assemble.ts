/**
 * The last step of the import: it runs the steps in their order (decode, world, geometry, flows, speeds, ids), builds
 * each step's slice of the game data from `FactorioData`, and writes the five lists of the configuration from what the
 * steps give, in the configuration's own types. It also gives the research block, the questions, the notes, the counts
 * of what is read and what is not, and what the layout view can draw.
 *
 * It writes the fields that the Sidecar's export wrote, by the export's rules, with three changes: no `sidecar_version`,
 * no `pickup_warnings` (a refused pickup is its unsupported capture and a note), and no `sink.drop` or `output_belt`.
 * `writeOutputLines` writes the `output_lines` section from the output lines that a walk of the belts gives; no step calls it yet.
 */
import { machineCanMake } from "../entities/machine/machine-rule";
import { isRecipeRef, sameItem, type ItemRef } from '../data/item-ref';
import type { FactorioData } from '../data/factorio-data-types';
import { byKind, isBuildEntity, ofKind, type BuildEntity, type EntityInput } from './build-entity';
import { decodeBlueprint, type DecodedBlueprint } from './decode';
import { resolveInserterFilters } from './flows-helpers';
import type { ImportBuild, ImportInputs, ImportNote, ImportOutcome, ImportUnit } from './outcome';
import { productSections, removedEntities, selectedUnits, type TerminalProduct } from './parts';
import { sharedLanesOf } from './shared-lanes';
import { isCombinator } from './stored-blueprint';
import { admitWorldEntities, worldOf, type BuildWorld } from './world';
import { Notes, byNumber, circuitCutSupply, labsRefused, own, unavailableProduct, wholeEdgesOfPaste, worldDataOf } from './assemble-data';
import { assemble } from './assemble-build';
import { refusedBeltDrills } from './drill-belts';



// ---------------------------------------------------------------- the import

/** A build, once more without the drills onto a belt that Check refuses in it: a paste must not end in a build that Check refuses for its drill */
const assembleForCheck: typeof assemble = (entities, inputs, data, world, paste_notes, inserter_filters, blueprint, cut) => {
    const assembled = assemble(entities, inputs, data, world, paste_notes, inserter_filters, blueprint, cut);
    const refused = "kind" in assembled ? [] : refusedBeltDrills(assembled.build, inputs.setpoint?.copies);
    return refused.length === 0 ? assembled : assemble(entities, inputs, data, world, paste_notes, inserter_filters, blueprint, cut, refused);
};

/** The build of a pasted blueprint, or why there is none. Pure: it reads only its arguments. */
export function assembleImport(text: string, inputs: ImportInputs, data: FactorioData): ImportOutcome {
    const decoded = decodeBlueprint(text);
    return decoded.kind === "problem" ? { kind: "problem", problem: decoded.problem } : assembleDecoded(decoded, inputs, data);
}

/** The build of a blueprint that is decoded already. Pure, as `assembleImport`. */
function assembleDecoded(decoded: DecodedBlueprint, inputs: ImportInputs, data: FactorioData): ImportOutcome {
    const whole = assembleWhole(decoded, inputs, data);
    return "kind" in whole ? whole : chosenPartOf(whole, inputs, data);
}

type DecodedEntities = Omit<DecodedBlueprint, "entities"> & { entities: readonly EntityInput[] };

/** The build of the whole blueprint, with what a cut and the lanes of a saved build read of it */
export type AssembledWhole = Exclude<ReturnType<typeof assemble>, { kind: "problem" }> & {
    decoded: DecodedEntities; entities: readonly BuildEntity[]; world: BuildWorld; paste_notes: ImportNote[]; inserter_filters: ReturnType<typeof resolveInserterFilters>;
};

/** The import of all that is in the blueprint, before a section is cut from it */
export function assembleWhole(decoded: DecodedEntities, inputs: ImportInputs, data: FactorioData): AssembledWhole | Extract<ImportOutcome, { kind: "problem" }> {
    const { entities: admitted, invalid, duplicates } = admitWorldEntities(decoded.entities);
    const recipe_choices: NonNullable<ImportBuild["circuit_recipe_choices"]> = [];
    const options_by_machine = new Map<string, string[]>();
    const entities: BuildEntity[] = admitted.map(input => {
        const name = isBuildEntity(input) ? input.prototype : input.name;
        const typed = byKind(input, own(data.entity_footprint, name)?.type);
        const machine_entity = ofKind(typed, "machine");
        if (machine_entity === undefined) return typed;
        // A machine whose recipe the game fixes makes it, also where the blueprint names none.
        const fixed_recipe = machine_entity.recipe ? undefined : own(data.crafting_machine, machine_entity.prototype)?.fixed_recipe;
        const entity = fixed_recipe === undefined ? machine_entity : { ...machine_entity, recipe: fixed_recipe };
        // Model only the explicit choice. Never read a live circuit value as a fixed recipe.
        if (!entity.circuit_set?.recipe?.wired || entity.recipe) return entity;
        const machine = data.crafting_machine[entity.prototype];
        if (machine?.type !== "assembling-machine") return entity;
        let options = options_by_machine.get(entity.prototype);
        if (!options) {
            options = Object.values(data.recipe)
                .filter(recipe => !recipe.hidden && (!machine.fixed_recipe || machine.fixed_recipe === recipe.name)
                    && Array.isArray(recipe.categories) && machineCanMake(machine, recipe.categories))
                .map(recipe => recipe.name);
            options_by_machine.set(entity.prototype, options);
        }
        recipe_choices.push({ entity_number: entity.entity_number, options });
        const chosen = inputs.circuit_recipes?.[entity.entity_number];
        if (!isRecipeRef(chosen) || !options.includes(chosen.name)
            || (chosen.quality !== "normal" && data.recipe[chosen.name].allow_quality === false)) return entity;
        const { recipe: _removed, ...rest_circuit } = entity.circuit_set;
        const { circuit_set: _old, ...without_circuit } = entity;
        return {
            ...without_circuit,
            recipe: chosen.name,
            recipe_quality: chosen.quality,
            ...(Object.keys(rest_circuit).length > 0 && { circuit_set: rest_circuit }),
        };
    });
    const world = worldOf(entities, worldDataOf(data));
    // the whole paste, before any cut: a selection cannot avoid the refusal
    if (labsRefused(world, entities, data)) return { kind: "problem", problem: "labs" };
    const input_notes = new Notes();
    for (const entry of invalid) input_notes.add("world:bad-entity", entry.entity_number, { subject_name: entry.name });
    for (const [number, duplicate] of duplicates) input_notes.add("world:duplicate-number", number, { duplicate });
    if (decoded.circuit_wires || decoded.entities.some(e => isCombinator({ name: isBuildEntity(e) ? e.prototype : e.name }))) input_notes.add("circuit:removed", 0);
    const paste_notes = input_notes.list();
    const inserter_filters = resolveInserterFilters(entities, inputs.inserterFilters);
    const assembled = assembleForCheck(entities, inputs, data, world, paste_notes, inserter_filters, decoded);
    if ("kind" in assembled) return assembled;
    if (recipe_choices.length) assembled.build.circuit_recipe_choices = recipe_choices;
    return { ...assembled, decoded, entities, world, paste_notes, inserter_filters };
}

/** The build of the section or the product that the inputs choose, else of the whole blueprint */
export function chosenPartOf(assembled: AssembledWhole, inputs: ImportInputs, data: FactorioData): ImportOutcome {
    const { build: whole, all_units, products, outside_feed_keys, geometry, lane_drops, settled, singleItemFeeders, drill_belts,
        decoded, entities, world, paste_notes, inserter_filters } = assembled;
    // `lane_drops` is of the whole paste: a section no longer has what the others drop onto its lanes
    const withSharedLanes = (build: ImportBuild): ImportBuild => {
        const shared_lanes = sharedLanesOf(build, lane_drops, whole.paste_causes);
        return shared_lanes.length === 0 ? build : { ...build, shared_lanes };
    };
    const scope = inputs.product === undefined ? selectedUnits(whole, inputs.selection) : [];
    if (inputs.product === undefined && scope.length === 0) return withSharedLanes(whole);
    const answers: Record<string, ItemRef> = {};
    for (const line of whole.layout.lines) {
        const belt = whole.belts.find(b => b.id === line.belt);
        for (const [index, lane] of (belt?.lanes ?? []).entries()) {
            const number = line.lane_lines?.[index];
            if (number !== undefined && lane.ingredient !== null) answers[`lane-item:${line.first}:${number}`] = lane.ingredient;
        }
    }
    const assembleCut = (kept: ImportUnit[], product?: ItemRef, discovering_products = false) => {
        const removed = removedEntities(all_units, kept);
        const removed_belt_pieces = new Set<number>();
        for (const { inserter, source, sink } of geometry.ends) {
            if (!removed.has(inserter)) continue;
            if (source?.target === "belt") removed_belt_pieces.add(source.entity_number);
            if (sink?.target === "belt") removed_belt_pieces.add(sink.entity_number);
        }
        const cut_entities = entities.filter(e => !removed.has(e.entity_number));
        const selected_inserters = new Set(kept.flatMap(u => u.inserters));
        return assembleForCheck(cut_entities, {
            ...inputs, answers: { ...answers, ...inputs.answers }, product,
            ...(product !== undefined && { setpoint: { ...inputs.setpoint, item: product } }),
        }, data, worldOf(cut_entities, worldDataOf(data)), paste_notes.filter(note => !removed.has(note.entity_number)), inserter_filters, decoded, {
            removed, removed_belt_pieces, whole_landings: geometry.landings, whole_fluid: whole.fluid_topology, selected_inserters, outside_feed_keys, settled, singleItemFeeders, drill_belts, discovering_products,
            feed_conflicts: new Map(whole.questions.flatMap(q => q.feed_conflict === undefined ? [] : [[q.key, q.feed_conflict] as const])),
            supply_items: circuitCutSupply(whole, selected_inserters, removed, answers, inputs.answers),
            requester_blockers: new Map(whole.requester_blockers?.map(blocker => [blocker.entity_number, blocker])),
            belt_places: new Map(whole.layout.lines.map(l => [l.first, l.place])),
            drill_places: new Map(whole.layout.drills.map(d => [d.entity_number, d.place])),
            ...wholeEdgesOfPaste(world),
        });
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
    const cutReply = (cut: ImportBuild, kept: ImportUnit[], choices: ImportBuild["products"], product?: ItemRef): ImportBuild => withSharedLanes({
        ...cut,
        layout: withFilledLanes(cut.layout),
        paste_causes: whole.paste_causes,
        units: whole.units, parts: whole.parts, products: choices,
        ...(whole.circuit_recipe_choices && { circuit_recipe_choices: whole.circuit_recipe_choices }),
        ...(whole.missing_circuit_recipes && { missing_circuit_recipes: whole.missing_circuit_recipes }),
        selection: {
            ...(product !== undefined && { product }),
            units: kept.map(u => u.key), parts: [...new Set(kept.map(u => u.part))].sort(byNumber), lanes: cut.selection!.lanes,
        },
        removed_entities: [...removedEntities(all_units, kept)].sort(byNumber),
        whole: {
            machines: whole.machines, drills: whole.drills, inserters: whole.inserters, belts: whole.belts, chests: whole.chests, layout: whole.layout, entities: whole.entities,
            paste_causes: whole.paste_causes,
            ...(whole.ground_inserters && { ground_inserters: whole.ground_inserters }),
            output_lines: whole.output_lines, output_lines_item: whole.output_lines_item,
            ...(whole.fluid_topology && { fluid_topology: whole.fluid_topology }),
        },
    });

    const chooseProduct = (item: ItemRef | undefined, candidates: TerminalProduct[], pending: ImportBuild, units: ImportUnit[]): ImportOutcome => {
        const product = candidates.find(candidate => sameItem(candidate.item, item));
        const choice = pending.products?.find(candidate => sameItem(candidate.item, product?.item));
        if (product === undefined || choice === undefined || choice.units.length === 0) return pending;
        const kept = units.filter(unit => choice.units.includes(unit.key));
        const picked = assembleCut(kept, product.item);
        if ("kind" in picked) return picked;
        const unavailable = unavailableProduct(product, picked);
        if (unavailable !== undefined) {
            choice.unavailable = unavailable;
            return pending;
        }
        return cutReply(picked.build, kept, pending.products, product.item);
    };
    if (inputs.product !== undefined) return chooseProduct(inputs.product, products, withSharedLanes(whole), all_units);

    const discovery = assembleCut(scope, undefined, true);
    if ("kind" in discovery) return discovery;
    if (discovery.build.machines.length === 0) return withSharedLanes(whole);
    const choices = productSections(discovery.products, scope);
    if (discovery.build.suggested_target !== null || choices.length <= 1) {
        const ordinary = assembleCut(scope);
        if ("kind" in ordinary) return ordinary;
        return cutReply(ordinary.build, scope, choices.length > 1 ? undefined : choices);
    }

    const pending = cutReply(discovery.build, scope, choices);
    return chooseProduct(inputs.sectionProduct, discovery.products, pending, scope);
}
