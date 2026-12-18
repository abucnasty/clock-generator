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
import { sameItem, type ItemRef } from '../data/item-ref';
import type { FactorioData } from '../data/factorio-data-types';
import { decodeBlueprint } from './decode';
import { resolveInserterFilters } from './flows';
import type { ImportBuild, ImportInputs, ImportOutcome, ImportUnit } from './outcome';
import { productSections, removedEntities, selectedUnits, type TerminalProduct } from './parts';
import { admitWorldEntities, worldOf } from './world';
import { Notes, byNumber, circuitCutSupply, labsRefused, unavailableProduct, wholeEdgesOfPaste, worldDataOf } from './assemble-data';
import { assemble } from './assemble-build';

export { outputLinesOf, writeOutputLines } from './assemble-output-lines';

export type { OutputLineSource, OutputLinesWalk, OutputLinesWriterInputs, OutputLinesWritten } from './assemble-output-lines';


export { CIRCUIT_NOTES, FLOWS_UNREAD_NOTES, GEOMETRY_NOTES, ID_DIFFERENCE_NOTES, ID_PROBLEM_NOTES, LEFT_OUT_DRILL_ID_NOTES, LEFT_OUT_DRILL_NOTES, LEFT_OUT_INSERTER_NOTES, PICKUP_NOTES, RECYCLER_NOTES, SPEED_PROBLEM_NOTES, SPEED_UNREAD_NOTES, WORLD_NOTES, flowsDataOf, geometryDataOf, idsDataOf, speedDataOf, worldDataOf } from './assemble-data';


export type { PickupRefusal } from './assemble-data';



// ---------------------------------------------------------------- the import

/** The build of a pasted blueprint, or why there is none. Pure: it reads only its arguments. */
export function assembleImport(text: string, inputs: ImportInputs, data: FactorioData): ImportOutcome {
    const decoded = decodeBlueprint(text);
    if (decoded.kind === "problem") return { kind: "problem", problem: decoded.problem };
    const { entities, invalid, duplicates } = admitWorldEntities(decoded.entities);
    const world_data = worldDataOf(data);
    const world = worldOf(entities, world_data);
    // the whole paste, before any cut: a selection cannot avoid the refusal
    if (labsRefused(world, entities, data)) return { kind: "problem", problem: "labs" };
    const input_notes = new Notes();
    for (const entry of invalid) input_notes.add("world:bad-entity", entry.entity_number, { subject_name: entry.name });
    for (const [number, duplicate] of duplicates) input_notes.add("world:duplicate-number", number, { duplicate });
    const paste_notes = input_notes.list();
    const inserter_filters = resolveInserterFilters(entities, inputs.inserterFilters);
    const assembled = assemble(entities, inputs, data, world, paste_notes, inserter_filters, decoded);
    if ("kind" in assembled) return assembled;
    const { build: whole, all_units, products, outside_feed_keys, geometry } = assembled;
    const scope = inputs.product === undefined ? selectedUnits(whole, inputs.selection) : [];
    if (inputs.product === undefined && scope.length === 0) return whole;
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
        return assemble(cut_entities, {
            ...inputs, answers: { ...answers, ...inputs.answers }, product,
            ...(product !== undefined && { setpoint: { ...inputs.setpoint, item: product } }),
        }, data, worldOf(cut_entities, world_data), paste_notes.filter(note => !removed.has(note.entity_number)), inserter_filters, decoded, {
            removed, removed_belt_pieces, whole_fluid: whole.fluid_topology, selected_inserters, outside_feed_keys, discovering_products,
            feed_conflicts: new Map(whole.questions.flatMap(q => q.feed_conflict === undefined ? [] : [[q.key, q.feed_conflict] as const])),
            supply_items: circuitCutSupply(whole, selected_inserters, removed, answers, inputs.answers),
            requester_blockers: new Map(whole.requester_blockers?.map(blocker => [blocker.entity_number, blocker])),
            belt_places: new Map(whole.layout.lines.map(l => [l.first, l.place])),
            drill_places: new Map(whole.layout.drills.map(d => [d.entity_number, d.place])),
            ...wholeEdgesOfPaste(world),
        });
    };
    const cutReply = (cut: ImportBuild, kept: ImportUnit[], choices: ImportBuild["products"], product?: ItemRef): ImportBuild => ({
        ...cut,
        paste_causes: whole.paste_causes,
        units: whole.units, parts: whole.parts, products: choices,
        ...(whole.missing_circuit_recipes && { missing_circuit_recipes: whole.missing_circuit_recipes }),
        selection: {
            ...(product !== undefined && { product }),
            units: kept.map(u => u.key), parts: [...new Set(kept.map(u => u.part))].sort(byNumber), lanes: cut.selection!.lanes,
        },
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
    if (inputs.product !== undefined) return chooseProduct(inputs.product, products, whole, all_units);

    const discovery = assembleCut(scope, undefined, true);
    if ("kind" in discovery) return discovery;
    if (discovery.build.machines.length === 0) return whole;
    const choices = productSections(discovery.products, scope);
    if (discovery.build.suggested_target !== null || choices.length <= 1) {
        const ordinary = assembleCut(scope);
        if ("kind" in ordinary) return ordinary;
        return cutReply(ordinary.build, scope, choices.length > 1 ? undefined : choices);
    }

    const pending = cutReply(discovery.build, scope, choices);
    return chooseProduct(inputs.sectionProduct, discovery.products, pending, scope);
}
