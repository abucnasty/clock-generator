import { compareItems, isItemRef, ItemSet, recipeRef, sameItem, type ItemQuality } from '../data/item-ref';
import * as O from 'fp-ts/Option';
import type { BeltConfig, ChestConfig, InserterConfig, MachineConfiguration, MiningDrillConfig } from '../config';
import type { OutputLines } from '../config/output-lines';
import { decodedItemRef, slotFilterRowStanding } from '../config/chest-filters';
import { laneStack, MAX_BELT_STACK_SIZE } from '../config/research-values';
import { inferSuggestedTarget, suggestedSetpointsOf, suggestedTargetOf } from '../config/suggested-target';
import { terminalFluidProducts, unsupportedFluidRefusalOf } from '../config/setpoint-check';
import assert from '../common/assert';
import { isBendPickup } from '../common/belt-pickup-layout';
import type { FactorioData } from '../data/factorio-data-types';
import { beltSpeedOf, laneItemsPerSecond } from '../entities/belt/belt-speed';
import { runsWithoutBendLimits } from '../entities/inserter/metadata/inserter-spec';
import { applyResearch } from './apply-research';
import { entitiesByNumber, ofKind, type BuildEntity } from './build-entity';
import { statedBurnerFuelOf, unsupportedBurnerFuelsOf } from './burner-fuels';
import type { DecodeOutcome } from './decode';
import { askExportRates, byProductLanesOf, withExports } from './export-lanes';
import { fluidTopologyOf } from './fluid-topology';
import { modeledFluidProducts } from '../config/setpoint-refusal';
import { drillBeltsOf, drillTargetRow, type DrillBelts, type RefusedBeltDrill } from './drill-belts';
import { flowsOf } from './flows';
import { isFilledByBuild } from './front-end-supply';
import { knownLaneItem, laneSettledEmpty, resolveInserterFilters, type FlowsData, type FlowsInputs } from './flows-helpers';
import { laneAtHeadOf, pathPositionsOf, type PlaceOnPath, type BuildGeometry, type EndEntity } from './geometry-paths';
import { asksCircuitRecipe, idsOf, type BuildIds, type DrillId, type IdsData, type InserterId } from './ids';
import type { DropLane, DropPosition, GroundInserter, ImportBuild, ImportEntity, ImportList, ImportSpeed, ImportInputs, ImportNote, ImportOutcome, ImportQuestion, ImportUnit, LayoutHeldBack, NoteCode, OutputEndAnswer, OutputLine } from './outcome';
import { NOT_CLOCKED_CODES, OUTPUT_END_ANSWERS, OUTPUT_END_DEFAULT, READ_KINDS, SHARING_ANSWERS } from './outcome';
import { withPlaceNumbers, withRowNumbers } from './numbered-ids';
import { placesOf, questionLayoutOf } from './question-layout';
import { siloBlockersOf } from './silo-blockers';
import { cutLaneRoles, partsOf, productSections, suppliedCutLanes, terminalProductsOf, type TerminalProduct } from './parts';
import { laneStackAt, singleItemFeedersOf, singleItemLanesOf, statedStackAt, type SingleItemFeeders } from './single-item-lanes';
import { speedsOf, type BeaconReach, type SpeedData, type SpeedResult } from './speeds';
import type { LaneDrops } from './shared-lanes';
import { splitterFeedsOf } from './splitter-feeds';
import { throttlesOf } from './throttles';
import { unsourcedChestsOf } from './unsourced-chests';
import { withSlotsBehindRedBarBlocked } from './wagon-red-bar';
import { tileOf, type BuildWorld, type Point } from './world';
import { walkOutputLines } from './output-walk';
import { BELT_LEFT_OUT_NOTES, CHEST_TYPES, CIRCUIT_NOTES, DRILL_TYPES, FLOWS_UNREAD_NOTES, GEOMETRY_NOTES, ID_DIFFERENCE_NOTES, ID_PROBLEM_NOTES, LEFT_OUT_INSERTER_NOTES, Notes, PICKUP_NOTES, QUESTION_ORDER, RECYCLER_NOTES, SPEED_PROBLEM_NOTES, SPEED_UNREAD_NOTES, WORLD_NOTES, byNumber, compareText, flowsDataOf, geometryDataOf, idsDataOf, itemsOfFilters, leftOutDrillsOf, notClockedOf, own, pickupPlacesOf, position, speedDataOf, unknownRecipeCauses, unknownRecipesOf, worstOf } from './assemble-data';
import type { Cut, PickupRefusal } from './assemble-data';
import { addBeltNotes, statedEmptyInserterReason, statedEmptyLinesOf } from './belt-overrides';
import { machineSpeedFields, withStatedMachineProductivity } from './machine-overrides';
import { chestContentsField, chestsForSuggestion, frontEndSupplyOf, siloCraftingSpeedField, withInserterEnableControl, withSiloOverrides } from './entity-overrides';
import { beltRowOf, withSharedLaneTiles } from './assemble-belts';
import { buildImportSpeeds, outputLinesOf, readEntityCounts, terminalsAtCut } from './assemble-output-lines';
import { collectAssemblyMarks, researchRows, type AssemblyMarks, type FrontEndMark } from './stated-marks';

/** Where the entities stand, and what follows from that alone. That of a section is without the others, but for what they drop onto its belts. */
export interface Placed { world: BuildWorld; geometry: BuildGeometry }

export function assemble(
    entities: readonly BuildEntity[], inputs: ImportInputs, data: FactorioData, { world, geometry }: Placed,
    paste_notes: readonly ImportNote[], inserter_filters: ReturnType<typeof resolveInserterFilters>,
    blueprint: Pick<Extract<DecodeOutcome, { kind: "blueprint" }>, "tiles" | "version">, cut?: Cut, refused_belt_drills: readonly RefusedBeltDrill[] = [],
): { build: ImportBuild; geometry: BuildGeometry; flows: ReturnType<typeof flowsOf>; all_units: ImportUnit[]; products: TerminalProduct[]; outside_feed_keys: ReadonlySet<string>; lane_drops: LaneDrops; settled: Cut["settled"]; singleItemFeeders: SingleItemFeeders; drill_belts: DrillBelts; marks: AssemblyMarks; walked_stacks: ReadonlySet<string>; walked_items: ReadonlySet<string>; beacon_reach: readonly BeaconReach[] }
    | Extract<ImportOutcome, { kind: "problem" }> {
    const entity_of = entitiesByNumber(entities);
    const build_entities = [...entity_of.values()];
    // (a) each step's data, built from the game data and typed as the step takes it
    const flows_data: FlowsData = flowsDataOf(data);
    const speed_data: SpeedData = speedDataOf(data);
    const ids_data: IdsData = idsDataOf(data);

    const answers = inputs.answers ?? {};
    const speeds: SpeedResult = speedsOf(build_entities, world, speed_data);
    const singleItemFeeders = cut?.singleItemFeeders ?? singleItemFeedersOf(world, geometry, entity_of, data);
    const drill_belts: DrillBelts = new Map([
        ...cut?.drill_belts ?? drillBeltsOf({ world, geometry, entity_of, speeds, singleItemFeeders, inputs, data }),
        ...refused_belt_drills.map(({ entity_number, ...entry }) => [entity_number, entry] as const)]);
    const flows_inputs: FlowsInputs = { answers, drill_belts,
        ...(inputs.lane_values !== undefined && { lane_values: inputs.lane_values }),
        ...(inputs.machine_fuels !== undefined && { machine_fuels: inputs.machine_fuels }),
        ...(inputs.chest_overrides !== undefined && { chest_overrides: inputs.chest_overrides }),
        ...(cut && { supply_items: cut.supply_items, requester_blockers: cut.requester_blockers, outside_feed_keys: cut.outside_feed_keys,
            settled_lanes: cut.settled.lanes, settled_outlets: cut.settled.outlets, feed_conflicts: cut.feed_conflicts, find_section_supplies: true }),
        ...(inputs.setpoint?.item !== undefined && { setpoint: { item: inputs.setpoint.item } }) };
    const flows = flowsOf(world, geometry, build_entities, flows_inputs, flows_data, inserter_filters);
    if (cut === undefined && flows.silo_filter_mismatch !== undefined) {
        return { kind: "problem", problem: "silo-belt-filter-quality-mismatch", entity_number: flows.silo_filter_mismatch };
    }
    const ids: BuildIds = withRowNumbers(idsOf(world, build_entities, geometry, flows, ids_data), inputs.numbers);
    // The drop still describes the pasted lane. It does not become a config row or an export of the cut.
    const omitted_supplies = new Set([...(flows.section_supplies?.unused ?? []), ...(flows.section_supplies?.unlinked ?? [])]);
    const selected_inserters = new Set([...(cut?.selected_inserters ?? [])].filter(inserter => !omitted_supplies.has(inserter)));
    const cut_lanes = cut === undefined ? [] : cutLaneRoles(geometry, flows, build_entities, data, selected_inserters, inserter_filters, inputs.machine_fuels);
    const supplied_lanes = cut === undefined ? new Set<string>()
        : suppliedCutLanes(geometry, flows, build_entities, data, selected_inserters, inserter_filters, inputs.machine_fuels);
    // the inserters that empty a lane into a voiding chest: left out, and the lane they empty is asked the rate it exports at (a line whose item is still asked may give either lane)
    const throttles = throttlesOf(world, geometry, build_entities, (first) => {
        const line = ids.lines.find((l) => l.line === first);
        return line?.why === "open" ? [1, 2] : (ids.belts.find((b) => b.id === line?.belt)?.lane_lines ?? []);
    });

    const notes = new Notes();
    for (const note of paste_notes) notes.add(note.code, note.entity_number, note);
    const speed_of = new Map(speeds.rows.map((row) => [row.entity_number, row]));
    const line_of = new Map(geometry.lines.map((line) => [line.first, line]));
    const pickup_of = new Map(geometry.pickups.map((p) => [p.inserter, p]));
    const drop_of = new Map(geometry.drops.map((d) => [d.inserter, d]));
    const ends_of = new Map(geometry.ends.map((e) => [e.inserter, e]));

    // ------------------------------------------------ machines
    const furnace_recipe = new Map(flows.machines.map(m => [m.entity_number, m]));
    const recipeOfMachine = (n: number): string => {
        const placed = world.entity(n);
        return (placed?.prototype === "furnace" ? furnace_recipe.get(n)?.recipe : ofKind(entity_of.get(n), "machine")?.recipe) ?? "";
    };
    const percent = (value: { toDecimal(): number } | undefined): number => (value === undefined ? 0 : value.toDecimal());
    const machines: MachineConfiguration[] = ids.machines.map((m) => {
        const e = entity_of.get(m.entity_number)!;
        const row = speed_of.get(m.entity_number);
        const recipe_quality = furnace_recipe.get(m.entity_number)?.quality ?? ofKind(e, "machine")?.recipe_quality ?? "normal";
        const speed_fields = machineSpeedFields(data, e.prototype, row, inputs.machine_overrides?.[m.entity_number]);
        const stated_fuel = statedBurnerFuelOf(own(flows_data.crafting_machines, e.prototype)?.burner_fuels, inputs.machine_fuels?.[m.entity_number]);
        return {
            id: m.id, recipe: recipeRef(recipeOfMachine(m.entity_number), recipe_quality as ItemQuality),
            productivity: percent(row?.productivity), ...speed_fields,
            ...(stated_fuel?.valid && { fuel: stated_fuel.fuel }),
            prototype: e.prototype, quality: e.quality as MachineConfiguration["quality"], position: position(e),
            ...(m.result_target !== null && { result_target: m.result_target }),
        } as MachineConfiguration;
    });

    const machine_base = machines.map(m => ({ id: m.id, recipe: m.recipe.name, productivity: m.productivity }));
    // A cut needs the item before it can ask which rates leave its belts. Caps only lower the rate of that same item.
    let cut_target = inputs.setpoint?.item;
    if (cut !== undefined && !cut.discovering_products && cut_target === undefined) {
        const researched = applyResearch({ machines, inserters: [], belts: [] }, {
            machines: machine_base, drills: [], silos: [], inserters: [], belts: [],
        }, inputs.research, data);
        cut_target = O.toNullable(inferSuggestedTarget(withStatedMachineProductivity(researched.build.machines, ids.machines, inputs.machine_overrides), flows.internal_items))?.item ?? null;
    }

    // ------------------------------------------------ the questions: the flows' two kinds and the sharing of a line
    const own_places = placesOf(world, geometry, DRILL_TYPES);
    const places = inputs.numbers !== undefined ? withPlaceNumbers(own_places, inputs.numbers) : { ...own_places, ...(cut !== undefined && {
        belt_places: cut.belt_places,
        drill_places: new Map([...own_places.drill_places].map(([n, place]) => [n, cut.drill_places.get(n) ?? place])),
    }) };
    const { drill_places, arm_lines, belt_places, line_of_piece } = places;

    const questions: ImportQuestion[] = flows.questions.map((q) => ({
        key: q.key,
        kind: q.type,
        subject: {
            label: q.type === "drill-ore" ? `Drill ${drill_places.get(q.subject.entity_number) ?? q.subject.entity_number}` : `Belt ${belt_places.get(q.subject.entity_number) ?? q.subject.entity_number}`,
            entity_number: q.subject.entity_number,
            ...(q.subject.lane !== undefined && { lane: q.subject.lane }),
        },
        candidates: [...q.candidates],
        ...(q.reason && { reason: q.reason }),
        ...(q.suggested_fuel !== undefined && { suggested_fuel: q.suggested_fuel }),
        ...(q.feed_conflict !== undefined && { feed_conflict: q.feed_conflict }),
    }));

    // (f) where the blueprint cannot show whether the copies share a line, and the user has more than one copy, it asks
    const copies = inputs.setpoint?.copies ?? 1;
    const sharing_answer = new Map<number, (typeof SHARING_ANSWERS)[number]>();
    const asks_sharing_lines = new Set<number>();
    const belt_by_line = new Map(ids.lines.flatMap(l => l.belt === null ? [] : [[l.line, ids.belts.find(b => b.id === l.belt)] as const]));
    for (const first of arm_lines) {
        const line = line_of.get(first)!;
        if (belt_by_line.get(first)?.lane_lines === null || !(copies > 1)) continue;
        if (line.sharing.some(s => s.basis === "default")) asks_sharing_lines.add(first);
        if (!line.sharing.some((s, index) => s.basis === "default" && inputs.lane_values?.[`${first}:${index + 1}`]?.sharing === undefined)) continue;
        const key = `lane-sharing:${first}`;
        const answer = own(answers, key);
        const sharing = SHARING_ANSWERS.find(value => !isItemRef(answer) && value === answer);
        if (sharing !== undefined) {
            sharing_answer.set(first, sharing);
            continue;
        }
        questions.push({ key, kind: "lane-sharing", subject: { label: `Belt ${belt_places.get(first)}`, entity_number: first }, candidates: [...SHARING_ANSWERS] });
    }
    // the lanes that a throttle empties: each but a by-product's asks how many items a second leave it; an answer above 0 makes the lane an export at that rate.
    // Only a lane whose one item is known is asked: not while its item is asked or depends on an answer, nor an empty lane
    const export_lanes = cut === undefined ? throttles
        : cut.discovering_products ? [] : cut_lanes.filter(l => l.role === "drops" && !sameItem(l.item, cut_target));
    const throttle_lanes = [...new Set(export_lanes.map((t) => `${t.line}:${t.lane}`))].map((key) => key.split(":").map(Number) as [number, 1 | 2])
        .filter(([first, lane]) => knownLaneItem(flows, first, lane) !== null && inputs.lane_values?.[`${first}:${lane}`]?.item !== null);
    const rate_of = new Map<string, number>();
    const by_product_lanes = new Set<string>();
    const asksRate = (first: number, lane: number) => throttle_lanes.some(([f, l]) => f === first && l === lane);

    // ------------------------------------------------ drills (g)
    const drill_flow = new Map(flows.drills.map((d) => [d.entity_number, d]));
    const drillDraft = (d: DrillId) => {
        const e = entity_of.get(d.entity_number)!;
        const row = speed_of.get(d.entity_number);
        const stated = inputs.drill_overrides?.[d.entity_number];
        const item = drill_flow.get(d.entity_number)?.ore?.item ?? null;
        return {
            id: d.id,
            type: e.prototype as MiningDrillConfig["type"],
            mined_item_name: item,
            speed_bonus: stated?.speed_bonus ?? row?.speed_bonus?.toDecimal() ?? 0,
            productivity: percent(row?.productivity),
            target: drillTargetRow(d.target),
            ...(stated?.enable_control !== undefined && { overrides: { enable_control: stated.enable_control } }),
            position: position(e),
            direction: e.direction,
        };
    };
    const drills: MiningDrillConfig[] = ids.drills.map(drill => {
        const draft = drillDraft(drill);
        assert(draft.mined_item_name !== null, "An admitted drill requires a mined item");
        return { ...draft, mined_item_name: draft.mined_item_name };
    });

    // ------------------------------------------------ belts (d): each id is one physical line (the merge below is of that one line)
    const { paths, folded_ties } = (inputs.setpoint?.copies ?? 1) > 1 ? { paths: new Map<number, PlaceOnPath>(), folded_ties: new Set<number>() }
        : pickupPlacesOf(world, geometry, ids.belts);
    const beltRow = beltRowOf({
        geometry, paths, copies, answers, lane_values: inputs.lane_values, belt_overrides: inputs.belt_overrides, sharing_answer, cut_lanes, supplied_lanes, asksRate, rates: rate_of, by_products: by_product_lanes,
    });
    const belts: BeltConfig[] = ids.belts.map(beltRow);

    // ------------------------------------------------ a buffer chest whose limit leaves it no slot: left out, with the inserters at it
    const storageOf = (e: BuildEntity): number => ofKind(e, "chest")?.bar ?? ofKind(e, "vehicle")?.inventory?.bar
        ?? (own(data.chest, e.prototype) as { inventory_size?: number } | undefined)?.inventory_size ?? 0;
    const no_slots = new Set(ids.chests.filter((c) => c.chest_type === "buffer-chest" && storageOf(entity_of.get(c.entity_number)!) <= 0).map((c) => c.id));
    for (const c of ids.chests) if (no_slots.has(c.id)) notes.add("chest:no-slots", c.entity_number);
    const atNoSlots = (end: { type: string; id: number }) => end.type === "chest" && no_slots.has(end.id);
    // a throttle and its chest are left out too
    const throttle_inserters = new Set(throttles.map((t) => t.inserter));
    const throttle_chests = new Set(throttles.map((t) => t.chest));
    // an inserter left out gets one note, the first that holds: a throttle, its pickup, its drop
    const left_out_inserters = new Set<number>();
    const leaveOut = (code: NoteCode, entity_number: number, reason?: string) => {
        if (left_out_inserters.has(entity_number)) return;
        left_out_inserters.add(entity_number);
        notes.add(code, entity_number, reason === undefined ? {} : { reason });
    };
    for (const t of throttles) {
        leaveOut("inserter-left-out:throttle", t.inserter);
        notes.add("chest:throttle", t.chest);
    }
    for (const n of flows.section_supplies?.unused ?? []) leaveOut("inserter-left-out:unused-supply", n);
    for (const n of flows.section_supplies?.unlinked ?? []) leaveOut("inserter-left-out:splitter-supply", n);
    const kept_inserters = ids.inserters.filter((i) => {
        if (omitted_supplies.has(i.entity_number)) return false;
        if (atNoSlots(i.source)) leaveOut(LEFT_OUT_INSERTER_NOTES.pickup, i.entity_number);
        else if (atNoSlots(i.sink)) leaveOut(LEFT_OUT_INSERTER_NOTES.drop, i.entity_number);
        return !atNoSlots(i.source) && !atNoSlots(i.sink) && !throttle_inserters.has(i.entity_number);
    });
    // A chest used only by omitted supplies leaves with them. It still has a physical inserter at it.
    const touched = new Set<number>();
    const omitted_supply_chests = new Set<number>();
    for (const { inserter, source, sink } of geometry.ends) {
        const chests = omitted_supplies.has(inserter) ? omitted_supply_chests : touched;
        if (source?.target === "chest") chests.add(source.entity_number);
        if (sink?.target === "chest") chests.add(sink.entity_number);
    }
    const filled_ids = new Set([...ids.drills.map((d) => d.target), ...ids.machines.map((m) => m.result_target)].filter((t) => t?.type === "chest").map((t) => t!.id));
    const filled = new Set(ids.chests.filter((c) => filled_ids.has(c.id)).map((c) => c.entity_number));
    for (const chest of omitted_supply_chests) if (touched.has(chest) || filled.has(chest)) omitted_supply_chests.delete(chest);
    // A chest with no inserter, drill or machine at it gets its own note.
    // a chest already left out keeps its one note
    const left_out = new Set([...ids.chests.filter((c) => no_slots.has(c.id)).map((c) => c.entity_number), ...throttle_chests]);
    const untouched = new Set(world.entities.filter((e) => CHEST_TYPES.includes(e.prototype ?? "")
        && !touched.has(e.entity_number) && !filled.has(e.entity_number) && !omitted_supply_chests.has(e.entity_number)
        && !left_out.has(e.entity_number)).map((e) => e.entity_number));
    for (const n of untouched) notes.add("chest:untouched", n);
    const used_requester_ids = new Set(kept_inserters.flatMap(i => flows.requester_arms?.has(i.entity_number) ? [i.source.id] : []));
    const kept_chests = ids.chests.filter((c) => !no_slots.has(c.id) && !throttle_chests.has(c.entity_number)
        && !untouched.has(c.entity_number) && !omitted_supply_chests.has(c.entity_number)
        && (c.name !== "requester-chest" || c.chest_type !== "infinity-chest" || used_requester_ids.has(c.id)));
    // a chest an inserter touches that has no chest row is read, and left out: its flows give it no one item, or it is linked to others
    const chest_rows = new Set(ids.chests.map((c) => c.entity_number));
    for (const e of world.entities) {
        if (!touched.has(e.entity_number) || chest_rows.has(e.entity_number)) continue;
        if (e.prototype === "linked-container") notes.add("chest:linked", e.entity_number);
        else if (e.prototype === "container" || e.prototype === "logistic-container") notes.add("chest:item-unknown", e.entity_number);
    }

    // ------------------------------------------------ inserters (b, e)
    const splitter_feeds = splitterFeedsOf(world, geometry, flows.drop_hands, ids.belts, kept_inserters, entity_of);
    const front_end_marks = new Map<number, FrontEndMark>();
    const inserterRow = (i: InserterId, notes: Notes, record_marks = false): InserterConfig => {
        const e = entity_of.get(i.entity_number)!;
        let source: Record<string, unknown> = { type: i.source.type, id: i.source.id };
        if (i.source.type === "belt") {
            const pickup = pickup_of.get(i.entity_number);
            const piece = pickup === undefined ? undefined : world.entity(pickup.piece);
            const entity_type = piece?.prototype ?? undefined;
            let layout = pickup?.pickup_layout.value ?? null;
            const length = pickup?.pickup_length.value ?? null;
            let refusal: PickupRefusal | null = pickup?.supply_problem.value ?? pickup?.problem.value ?? null;
            if (length === null || layout === null || entity_type === undefined) refusal ??= "unsupported";
            const source_belt = ids.belts.find(belt => belt.id === i.source.id);
            const physical_lines = source_belt?.lane_lines ?? null;
            const at_bend = isBendPickup(layout ?? undefined);
            // where the lanes are not known, the pickup without the limits of a bend takes lane 1 as the bend's line 1
            const bend_lines = !at_bend ? null : physical_lines ?? (runsWithoutBendLimits({ prototype: e.prototype, quality: e.quality, layout: layout!, mirrored: e.mirror })
                ? ([1, 2] as const).slice(0, source_belt?.lanes.length) : null);
            if (at_bend && bend_lines === null) {
                refusal ??= "bend";
                layout = null;
            }
            const place = pickup === undefined ? undefined : paths.get(pickup.piece);
            const path_position = refusal === null && place !== undefined && physical_lines?.length ? pathPositionsOf(place, physical_lines) : undefined;
            const near_lane = laneAtHeadOf(place, pickup?.near_lane.value ?? null);
            const assumed_kept_fed = refusal === null && layout === "front-straight-end" && !isFilledByBuild(world, geometry.landings, world.piece(pickup!.piece)!);
            const supply = frontEndSupplyOf(layout, assumed_kept_fed, inputs.inserter_overrides?.[i.entity_number]);
            if (record_marks) front_end_marks.set(i.entity_number, { front_straight_end: layout === "front-straight-end", calculated: assumed_kept_fed ? "kept_fed" : null });
            source = {
                ...source,
                ...(splitter_feeds.has(i.entity_number) && { splitter_feeds: splitter_feeds.get(i.entity_number) }),
                ...(path_position !== undefined && { path_position }),
                ...(refusal === null && bend_lines !== null && { pickup_lane_lines: bend_lines.map(line => place?.lanes[line - 1] ?? line) }),
                ...(near_lane !== null && { near_lane }), ...(length !== null && { pickup_length: length }), ...(layout !== null && { pickup_layout: layout }),
                ...(supply.value !== undefined && { front_end_supply: supply.value }),
                pickup_capture: refusal === null
                    ? { status: "supported", model: "belt", model_version: at_bend ? 4 : 2, entity_type, entity_name: piece!.name, ...(layout === "bend-right-upstream" && e.mirror && { mirrored: true }) }
                    : { status: "unsupported", ...(entity_type !== undefined && { entity_type }), ...(piece !== undefined && { entity_name: piece.name }), reason: refusal },
            };
            if (refusal !== null) notes.add(PICKUP_NOTES[refusal], i.entity_number);
            if (supply.defaulted) notes.based("default", "front-end-supply", i.entity_number);
            if (folded_ties.has(i.entity_number)) notes.add("geometry:folded-lane-tie", i.entity_number);
            if (pickup) {
                for (const basis of worstOf(pickup.near_lane.basis, pickup.pickup_length.basis, pickup.pickup_layout.basis, pickup.problem.basis, pickup.supply_problem.basis)) notes.based(basis, "pickup", i.entity_number);
            }
        }
        let sink: Record<string, unknown> = { type: i.sink.type, id: i.sink.id };
        if (i.sink.type === "belt") {
            const drop = drop_of.get(i.entity_number);
            if (drop) {
                const tiles = drop.side_load_tiles.value;
                sink = { ...sink, ...(tiles !== null && { drop_capture: { status: "side-loaded", tiles } }), belt_direction: drop.belt_direction.value };
                if (tiles !== null) notes.add("drop:side-loaded", i.entity_number, { value: tiles });
                notes.based(drop.side_load_tiles.basis, "side-load-tiles", i.entity_number);
                notes.based(drop.belt_direction.basis, "belt-direction", i.entity_number);
                // a drop's line carries one note: on a curve or an underground end it is the flows' note on the line
                const line = line_of_piece.get(drop.piece);
                const pinned = flows.unread.some((u) => u.code === "drop-lane-outside-pin" && u.entity_number === line);
                if (!pinned) notes.based(drop.line.basis, "drop-line", i.entity_number);
            }
        }
        const ends = ends_of.get(i.entity_number);
        if (ends) notes.based(ends.basis, "inserter-ends", i.entity_number);
        const filter = inserter_filters.get(i.entity_number);
        if (filter?.missing_item) notes.add("filter-no-item:filters", i.entity_number);
        // a spoil priority changes no row: the clock does not model spoiling, so the inserter only gets a note; any other value gets none
        const spoil_priority = ofKind(e, "inserter")?.spoil_priority;
        if (spoil_priority === "spoiled-first") notes.add("inserter:spoiled-first", i.entity_number);
        if (spoil_priority === "fresh-first") notes.add("inserter:fresh-first", i.entity_number);
        const requester_items = flows.requester_arms?.get(i.entity_number);
        return withInserterEnableControl({
            id: i.id,
            source,
            sink,
            prototype: e.prototype,
            quality: e.quality,
            ...(requester_items ? { filters: requester_items } : filter?.items.length ? { filters: filter.items } : {}),
            ...(!requester_items && filter?.blacklist && { filter_mode: "blacklist" }),
            position: position(e),
            direction: e.direction,
        } as unknown as InserterConfig, inputs.inserter_overrides?.[i.entity_number]);
    };
    const inserters: InserterConfig[] = kept_inserters.map((i) => inserterRow(i, notes, true));

    // ------------------------------------------------ chests (b)
    const slotFiltersOf = (e: BuildEntity) => itemsOfFilters(ofKind(e, "vehicle")?.inventory?.filters, () => notes.add("filter-no-item:inventory", e.entity_number))
        .flatMap((row): NonNullable<Extract<ChestConfig, { type: "car" }>["slot_filters"]> => {
            const standing = slotFilterRowStanding(row);
            if (standing.kind === "ignored") { notes.add("filter-inexact-quality:inventory", e.entity_number); return []; }
            return [standing.kind === "blocks" ? { slot: row.index, blocked: true } : { slot: row.index, item: standing.item }];
        });
    const chests: ChestConfig[] = kept_chests.map((c): ChestConfig => {
        const e = entity_of.get(c.entity_number)!;
        if (c.chest_type === "infinity-chest") {
            if (c.name === "requester-chest") {
                notes.add("chest:requester-stock", c.entity_number);
                return {
                    type: "infinity-chest",
                    id: c.id,
                    item_filter: c.items.map(item_name => ({ item_name, request_count: own(data.item, item_name.name)!.stack_size })),
                    remove_unfiltered_items: false,
                    position: position(e),
                };
            }
            const infinity = ofKind(e, "chest")?.infinity;
            const filters = (infinity?.filters ?? []).flatMap(f => {
                const key = decodedItemRef(f.item, f.quality);
                return key === undefined ? [] : [{ item_name: key, request_count: f.mode === "at-most" ? 0 : (f.count ?? 0) }];
            }).sort((a, b) => compareItems(a.item_name, b.item_name));
            return { type: "infinity-chest", id: c.id, item_filter: filters, remove_unfiltered_items: infinity?.remove_unfiltered_items === true, position: position(e) } as ChestConfig;
        }
        if (c.chest_type === "rocket-silo") {
            const stated = inputs.chest_overrides?.[c.entity_number];
            return {
                type: "rocket-silo", id: c.id,
                recipe_quality: (ofKind(e, "rocket-silo")?.recipe_quality ?? "normal") as "normal",
                ...siloCraftingSpeedField(speed_of.get(c.entity_number), stated),
                productivity: percent(speed_of.get(c.entity_number)?.productivity),
                ...chestContentsField(c.chest_type, stated, flows.unknown_feed_chests?.has(c.entity_number) === true),
                position: position(e),
            } as ChestConfig;
        }
        if (c.chest_type === "cargo-wagon" || c.chest_type === "car" || c.chest_type === "tank") {
            const slot_filters = c.chest_type === "cargo-wagon" ? withSlotsBehindRedBarBlocked(slotFiltersOf(e), e, data) : slotFiltersOf(e);
            return {
                type: c.chest_type,
                id: c.id,
                ...(c.chest_type === "cargo-wagon" && { quality: e.quality }),
                ...(slot_filters.length > 0 && { slot_filters }),
                ...chestContentsField(c.chest_type, inputs.chest_overrides?.[c.entity_number], flows.unknown_feed_chests?.has(c.entity_number) === true),
                position: position(e),
            } as ChestConfig;
        }
        return { type: "buffer-chest", id: c.id, storage_size: storageOf(e), item_filter: c.items[0], prototype: e.prototype, position: position(e) };
    });

    // ------------------------------------------------ the filters that are not written: a splitter's or loader's with no item
    for (const e of build_entities) {
        const type = world.entity(e.entity_number)?.prototype ?? null;
        const splitter_filter = ofKind(e, "splitter")?.filter;
        if (type === "splitter" && splitter_filter !== undefined && (splitter_filter.item === undefined || splitter_filter.item === "")) notes.add("filter-no-item:splitter", e.entity_number);
        if ((type === "loader" || type === "loader-1x1") && ofKind(e, "loader")?.filters?.some((f) => f.item === undefined || f.item === "")) notes.add("filter-no-item:filters", e.entity_number);
    }

    // ------------------------------------------------ the bases of the belts' values (i)
    addBeltNotes({
        belt_ids: ids.belts, belts, line_of, paths, world, copies, cut, asksRate, sharing_answer,
        lane_values: inputs.lane_values, belt_overrides: inputs.belt_overrides, notes,
    });
    if (geometry.copy_offset.value !== null) notes.based(geometry.copy_offset.basis, "copy-offset", 0);

    // ------------------------------------------------ the steps' own notes (i)
    for (const p of world.problems) notes.add(WORLD_NOTES[p.code], p.entity_number);
    for (const p of geometry.problems) notes.add(GEOMETRY_NOTES[p.code], p.entity_number);
    for (const u of flows.unread) notes.add(FLOWS_UNREAD_NOTES[u.code], u.entity_number, u.lane === undefined ? {} : { lane: u.lane });
    for (const c of flows.circuit_set) notes.add(c.sets === "recipe" && c.wired ? "circuit:wired-recipe" : CIRCUIT_NOTES[c.sets], c.entity_number);
    for (const r of flows.recyclers) if (r.reason !== null) notes.add(RECYCLER_NOTES[r.reason], r.entity_number);
    for (const n of flows.no_product) notes.add("furnace:no-product", n);
    for (const row of speeds.rows) for (const u of row.unread) notes.add(SPEED_UNREAD_NOTES[u.reason], row.entity_number, { field: u.field });
    for (const p of speeds.problems) notes.add(SPEED_PROBLEM_NOTES[p.problem], p.entity_number);
    for (const d of ids.differences) notes.add(ID_DIFFERENCE_NOTES[d.code], d.entity_number, d.lane === undefined ? {} : { lane: d.lane });
    for (const p of ids.problems) notes.add(ID_PROBLEM_NOTES[p.code], p.entity_number ?? 0);
    // a belt line with no id: nothing is known to move on it, or the flows put no item on it
    const stated_empty_lines = statedEmptyLinesOf(ids, flows.applied_lanes);
    for (const l of ids.lines) if (l.why === "no-value" || l.why === "no-item") notes.add(BELT_LEFT_OUT_NOTES[l.why], l.line, stated_empty_lines.has(l.line) ? { reason: "left out: its lanes are stated as empty, so it carries no item." } : {});

    // ------------------------------------------------ the crafting machines that get no row: one note each, with the first reason that holds
    const not_clocked = notClockedOf(world, build_entities, flows, ids);
    const missing_circuit_recipes = cut === undefined
        ? not_clocked.filter(m => m.code === "circuit:wired-recipe" && asksCircuitRecipe(own(data.crafting_machine, m.name))).map(m => m.entity_number)
        : [];
    for (const { entity_number, code } of not_clocked) {
        for (const other of NOT_CLOCKED_CODES) if (other !== code) notes.remove(other, entity_number);
        notes.add(code, entity_number);
    }

    // ------------------------------------------------ research (h): the base, then the profile's numbers and stated physical overrides
    const { base, researched, applied: listed, calculated: listed_calc } = researchRows({
        machines, machine_base, machine_ids: ids.machines, drills, drill_ids: ids.drills,
        inserters, inserter_ids: kept_inserters, belts, belt_ids: ids.belts, chests, chest_ids: kept_chests,
        entity_of, singleItemFeeders, inputs, data,
    });
    base.inserters.forEach(({ stack_size: wanted }, index) => {
        const hand = researched.build.inserters[index].stack_size;
        if (wanted !== undefined && hand !== undefined && wanted > hand) notes.add("inserter:hand-capped", kept_inserters[index].entity_number, { value: hand });
    });

    // ------------------------------------------------ the setpoint the machines suggest (g)
    listed.machines = withStatedMachineProductivity(listed.machines, ids.machines, inputs.machine_overrides);
    const suggestion_chests = chestsForSuggestion(listed.chests ?? [], kept_chests, inputs.chest_overrides);
    const { chests: silo_chests, auto_remove_cargo } = withSiloOverrides(listed, kept_chests, inputs.chest_overrides, data, flows_data);
    listed.chests = silo_chests;
    const machine_number = new Map(ids.machines.map(entry => [entry.id, entry.entity_number]));
    const products = terminalProductsOf(
        listed.machines.map(machine => ({ machine, entity_number: machine_number.get(machine.id)! })),
        world, geometry, flows, build_entities, new Set(kept_inserters.map(arm => arm.entity_number)), data, inserter_filters,
    );
    const machine_config = new Map(listed.machines.map(config => [config.id, config]));
    const fluid_topology = fluidTopologyOf({ world, entities: build_entities, data, version: blueprint.version, tiles: blueprint.tiles,
        machines: ids.machines.flatMap(({ id, entity_number }) => {
            const config = machine_config.get(id);
            return config === undefined ? [] : [{ entity_number, config }];
        }),
        cut: cut && { removed: cut.removed, whole: cut.whole_fluid },
    });
    const modeled_fluids = modeledFluidProducts(fluid_topology);
    const fluid_products = [...new ItemSet([
        ...terminalFluidProducts(listed.machines.map(machine => machine.recipe.name)),
        ...modeled_fluids,
    ])];
    const picked = inputs.setpoint?.item;
    const picked_fluid = picked !== undefined && fluid_products.some(entry => sameItem(entry, picked));
    const needs_product = (cut === undefined || cut.discovering_products) && products.length > 1
        && (picked === undefined || !modeled_fluids.some(fluid => sameItem(fluid, picked)));
    const terminal = cut !== undefined && inputs.product !== undefined
        ? products.find(product => sameItem(product.item, inputs.product))
        : !picked_fluid && products.length === 1 ? products[0] : undefined;
    // the lines, the drills and the inserters by number, and the rows the open questions keep out of the lists: built by the code of the written rows, with notes of no list
    const numbered = questionLayoutOf({
        world, geometry, flows, ids, places, entity_of, kept_inserters, kept_chests, omitted_inserters: omitted_supplies, inserter_numbers: inputs.numbers?.inserters,
        include_route_geometry: cut === undefined && inputs.omitRouteGeometry !== true,
    });
    // a rate is asked where the lane's item is a demand of the setpoint's item (by-product-lanes.ts): the rates can only lower the
    // suggested rate, so the item that the import suggests is known without them
    const export_target = cut_target ?? (needs_product || (products.length === 0 && fluid_products.length === 0) ? null
        : terminal?.item ?? O.toNullable(inferSuggestedTarget(listed.machines, flows.internal_items, undefined, fluid_products))?.item ?? null);
    const isByProduct = byProductLanesOf(listed, numbered, flows, i => inserterRow(i, new Notes()), export_target);
    questions.push(...askExportRates(throttle_lanes, { flows, answers, lane_values: inputs.lane_values, belt_places, isByProduct }, rate_of, by_product_lanes));
    questions.sort((a, b) => QUESTION_ORDER.indexOf(a.kind) - QUESTION_ORDER.indexOf(b.kind) || a.subject.entity_number - b.subject.entity_number || (a.subject.lane ?? 0) - (b.subject.lane ?? 0));
    listed.belts = withSharedLaneTiles(listed.belts.map((belt, index) => withExports(belt, ids.belts[index], rate_of, by_product_lanes, inputs.lane_values)), {
        world, geometry, flows, entities: build_entities, data, filters: inserter_filters, paths, copies,
        belt_ids: ids.belts, inserters: listed.inserters, inserter_ids: kept_inserters, chests: listed.chests ?? [], machine_fuels: inputs.machine_fuels,
    });
    const outputs = {
        inserters: listed.inserters, belts: listed.belts,
        ...(terminal !== undefined && { target_producers: new Set(terminal.producers.map(producer => producer.id)) }),
    };
    const rest = { chests: suggestion_chests, drills: listed.drills?.configs ?? [] };
    const terminal_target = terminal === undefined ? undefined : {
        item: terminal.item, copies: 1, items_per_second: terminal.producers.reduce((sum, producer) => sum + producer.rate, 0),
    };
    const suggest = (output_lines?: OutputLines) => {
        if ((products.length === 0 && fluid_products.length === 0) || needs_product) return O.none;
        return suggestedTargetOf(undefined, listed.machines, { ...outputs, output_lines }, rest, flows.internal_items, picked ?? undefined, terminal_target, fluid_products);
    };
    const suggested = suggest();

    // ------------------------------------------------ the output lines: the walk from the target item's drops (output-walk.ts)
    const target = needs_product ? null : cut_target ?? O.toNullable(suggested)?.target.item ?? null;
    const fluid_target = fluid_products.some(entry => sameItem(entry, target));
    const walk_target = fluid_target ? null : target;
    const belt_of_line = new Map(ids.lines.map((l) => [l.line, l.belt]));
    const belt_ids = new Map(ids.belts.map((b) => [b.id, b]));
    const output_end_answers = new Map<number, OutputEndAnswer>();
    for (const [key, value] of Object.entries(answers)) {
        if (!key.startsWith("output-end:") || isItemRef(value)) continue;
        const entrance = Number(key.slice("output-end:".length));
        const choice = OUTPUT_END_ANSWERS.find((candidate) => candidate === value);
        if (Number.isInteger(entrance) && choice !== undefined) output_end_answers.set(entrance, choice);
    }
    const walked_stacks = new Set<string>();
    const walked_items = new Set<string>();
    const walked = walkOutputLines({
        world, geometry, flows, read: entity_of, geometry_data: geometryDataOf(data), target: walk_target,
        stackOf: ({ belt, lane, physical }, piece) => {
            const first = piece === undefined ? undefined : line_of_piece.get(piece);
            if (first !== undefined && inputs.lane_values?.[`${first}:${physical}`]?.item !== undefined) walked_items.add(`${first}:${physical}`);
            const row = listed.belts.find(item => item.id === belt);
            if (row !== undefined) return row.lanes[(lane ?? 1) - 1]?.stack_size ?? laneStack(inputs.research.bonuses);
            if (first === undefined) return laneStack(inputs.research.bonuses);
            if (statedStackAt(inputs.lane_values, first, physical) !== undefined) walked_stacks.add(`${first}:${physical}`);
            return laneStackAt(singleItemFeeders, first, physical, inputs.research.bonuses, inputs.lane_values);
        },
        inserters: kept_inserters.map((i) => ({ id: i.id, entity_number: i.entity_number, marked: i.sink.type === "belt" && drop_of.get(i.entity_number)?.side_load_tiles.value != null })),
        sourceOf: (piece, physical) => {
            const first = line_of_piece.get(piece);
            const belt = first === undefined ? null : belt_of_line.get(first) ?? null;
            const at = belt === null ? -1 : (belt_ids.get(belt)?.lane_lines ?? []).indexOf(physical);
            return { belt, lane: at < 0 ? null : at + 1, physical };
        },
        carriesItem: ({ belt, lane }) => listed.belts.find(row => row.id === belt)?.lanes[(lane ?? 0) - 1]?.ingredient != null,
        nameOf: (id) => {
            const name = own(data.names?.item, id) ?? id.replace(/-/g, " ");
            return name.charAt(0).toLowerCase() + name.slice(1);
        },
        ...(cut !== undefined && { whole_edges: cut.whole_edges, whole_dead_ends: cut.whole_dead_ends }),
        ...(output_end_answers.size > 0 && { output_end_answers }),
    });
    const lines = outputLinesOf(walked, listed.belts, listed.inserters, new Map(kept_inserters.map((i) => [i.id, i.entity_number])));
    for (const entrance of lines.unpaired_entrances) {
        if (output_end_answers.has(entrance)) continue;
        const first = line_of_piece.get(entrance);
        const place = first === undefined ? undefined : belt_places.get(first);
        questions.push({
            key: `output-end:${entrance}`,
            kind: "output-end",
            subject: { label: `Belt ${place ?? entrance}`, entity_number: entrance },
            candidates: [...OUTPUT_END_ANSWERS],
            default_answer: OUTPUT_END_DEFAULT,
        });
    }
    if (lines.unpaired_entrances.length > 0) {
        questions.sort((a, b) => QUESTION_ORDER.indexOf(a.kind) - QUESTION_ORDER.indexOf(b.kind) || a.subject.entity_number - b.subject.entity_number || (a.subject.lane ?? 0) - (b.subject.lane ?? 0));
    }
    for (const fallback of lines.fallbacks) {
        if (fallback.entity === null) continue;
        notes.remove("drop:side-loaded", fallback.entity);
        notes.add("drop:output-line-fallback", fallback.entity, { reason: fallback.reason });
    }
    for (const entity of lines.dropped) notes.remove("drop:side-loaded", entity);
    // the suggestion again with the lines it was walked for: the lanes at their ends hold it where a part of them may install
    const suggestion = lines.section !== null && "drops" in lines.section && sameItem(O.toNullable(suggested)?.target.item, walk_target)
        ? suggest(lines.section)
        : suggested;
    // the chests of the loaders that end the written lines are their ends: no longer untouched
    for (const loader of lines.loaders) {
        const chest = world.piece(loader)?.loader?.chest;
        if (chest != null && untouched.delete(chest)) {
            notes.remove("chest:untouched", chest);
            // read now, as the line's end, with no row of the lists (the untouched chests got none): left out, with its reason
            notes.add("chest:line-end", chest);
        }
    }

    // ------------------------------------------------ what is read and what is not
    const not_clocked_numbers = new Set(not_clocked.map((m) => m.entity_number));
    const { counts, ignored } = readEntityCounts(world, geometry, flows, not_clocked_numbers, untouched, omitted_supply_chests);

    // ------------------------------------------------ the layout view's values, not written
    const drop_lanes: DropLane[] = geometry.drops.map((d) => ({ inserter: d.inserter, piece: d.piece, line: d.line.value }));
    const drop_positions: DropPosition[] = geometry.drops.map((d) => ({ inserter: d.inserter, x: ends_of.get(d.inserter)!.drop.x, y: ends_of.get(d.inserter)!.drop.y }));
    const output_firsts = [...new Set(geometry.drops.map((d) => line_of_piece.get(d.piece)).filter((n): n is number => n !== undefined))].sort(byNumber);
    const output_lines: OutputLine[] = output_firsts.map((first) => ({ first, pieces: [...line_of.get(first)!.pieces] }));
    // what the ids leave out gets its note at each ask, also while a question is open, unless an open question holds it back.
    // A drill can be waiting even when its target has no row to draw in the layout.
    const held_inserters = new Set(numbered.held.inserters.map((i) => i.entity_number));
    const waiting_drills = new Set([...questions.filter((q) => q.kind === "drill-ore").map((q) => q.subject.entity_number), ...numbered.held.drills.map((d) => d.entity_number)]);
    // the pickup comes before the drop: one whose drop reaches nothing but whose pickup is a chest with no slot gets the pickup's note
    const no_slot_chests = new Set(ids.chests.filter((c) => no_slots.has(c.id)).map((c) => c.entity_number));
    const pickup_at_no_slots = new Set(geometry.ends.filter((e) => e.source?.target === "chest" && no_slot_chests.has(e.source.entity_number)).map((e) => e.inserter));
    const tileKey = ({ x, y }: Point): string => `${x},${y}`;
    const unplaced_tiles = new Set(world.entities.filter(e => !e.placed).map(e => tileKey(tileOf(e.position))));
    const isEmptyGround = (point: Point, resolved: EndEntity | null, candidates: readonly number[]): boolean => {
        if (resolved !== null || candidates.length > 0) return false;
        const tile = tileOf(point);
        return world.entityAt(tile) === undefined && !unplaced_tiles.has(tileKey(tile));
    };
    const ground_ends = new Map<number, { end: GroundInserter["end"]; pickup?: string; drop?: string; connected_number?: number }>();
    const ground_pickups = new Set<string>();
    const ground_drops = new Set<string>();
    for (const i of ids.left_out_inserters) {
        if (held_inserters.has(i.entity_number)) continue;
        if (pickup_at_no_slots.has(i.entity_number)) {
            leaveOut(LEFT_OUT_INSERTER_NOTES.pickup, i.entity_number);
            continue;
        }
        const ends = ends_of.get(i.entity_number);
        const ground_pickup = ends !== undefined && isEmptyGround(ends.pickup, ends.source, ends.source_candidates);
        const ground_drop = ends !== undefined && isEmptyGround(ends.drop, ends.sink, ends.sink_candidates);
        if (ends === undefined || (!ground_pickup && !ground_drop)) {
            leaveOut(LEFT_OUT_INSERTER_NOTES[i.end], i.entity_number, statedEmptyInserterReason(i.end, ends, line_of_piece, stated_empty_lines));
            continue;
        }
        const pickup = ground_pickup ? tileKey(tileOf(ends.pickup)) : undefined;
        const drop = ground_drop ? tileKey(tileOf(ends.drop)) : undefined;
        if (pickup !== undefined) ground_pickups.add(pickup);
        if (drop !== undefined) ground_drops.add(drop);
        const end = ground_pickup && ground_drop ? "both" : ground_pickup ? "pickup" : "drop";
        const connected_number = (end === "drop" ? ends.source : end === "pickup" ? ends.sink : null)?.entity_number;
        ground_ends.set(i.entity_number, { end, pickup, drop, connected_number });
        leaveOut(`inserter-left-out:ground-${end}`, i.entity_number);
    }
    const left_out_drills = leftOutDrillsOf(world, flows, ids, waiting_drills, stated_empty_lines, drill_belts);
    for (const { entity_number, code, reason } of left_out_drills) notes.add(code, entity_number, reason === undefined ? {} : { reason });
    const unlisted = new Notes();
    const held_belt_ids = numbered.held.belts.map(b => ({ id: b.place, lines: [b.first], first_line: b.first, items: [], lanes: b.items.map((ingredient) => ({ ingredient })), lane_lines: [1, 2] as (1 | 2)[] }));
    const held_researched = researchRows({
        drills: numbered.held.drills.map(drillDraft), drill_ids: numbered.held.drills,
        inserters: numbered.held.inserters.map((i) => inserterRow(i, unlisted, true)), inserter_ids: numbered.held.inserters,
        belts: held_belt_ids.map(beltRow), belt_ids: held_belt_ids,
        entity_of, singleItemFeeders, inputs, data,
    });
    const held_back: LayoutHeldBack = {
        belts: held_researched.applied.belts,
        inserters: held_researched.applied.inserters,
        drills: held_researched.applied.drills?.configs ?? [],
    };
    const researched_values = {
        machines: listed_calc.machines,
        drills: new Map([...listed_calc.drills, ...held_researched.calculated.drills]),
        silos: listed_calc.silos,
        belt_stacks: new Map([...listed_calc.belt_stacks, ...held_researched.calculated.belt_stacks]),
    };

    // ------------------------------------------------ each entity by its number, and the row of the lists it is
    const row_of = new Map<number, { list: ImportList; id: number }>();
    for (const m of ids.machines) row_of.set(m.entity_number, { list: "machines", id: m.id });
    for (const d of ids.drills) row_of.set(d.entity_number, { list: "drills", id: d.id });
    for (const i of kept_inserters) row_of.set(i.entity_number, { list: "inserters", id: i.id });
    for (const c of kept_chests) row_of.set(c.entity_number, { list: "chests", id: c.id });
    for (const b of ids.belts) for (const n of b.lines) for (const piece of line_of.get(n)?.pieces ?? []) if (!row_of.has(piece)) row_of.set(piece, { list: "belts", id: b.id });
    // the speeds also have entities that get no row, which their own notes tell of
    for (const n of speeds.quality_module_owners ?? []) if (row_of.has(n)) notes.add("speeds:quality-modules", n);
    const ground_inserters: GroundInserter[] = [...ground_ends].sort(([a], [b]) => a - b).map(([entity_number, ground]) => {
        const { prototype: name, quality, position } = entity_of.get(entity_number)!;
        const { pickup, drop } = ends_of.get(entity_number)!;
        const connected = ground.connected_number === undefined ? undefined : row_of.get(ground.connected_number);
        const chained = (ground.drop !== undefined && ground_pickups.has(ground.drop))
            || (ground.pickup !== undefined && ground_drops.has(ground.pickup));
        return { entity_number, name, quality, position, pickup, drop, end: ground.end, chained, ...(connected && { connected }) };
    });
    const import_entities: ImportEntity[] = [...build_entities].sort((a, b) => a.entity_number - b.entity_number).map((e) => {
        const row = row_of.get(e.entity_number);
        const editable = ends_of.has(e.entity_number) && e.circuit_set?.filters !== undefined;
        const inserter = own(data.inserter, e.prototype) !== undefined;
        return { entity_number: e.entity_number, name: e.prototype, ...(inserter && { quality: e.quality }), ...(row !== undefined && { row }),
            ...(editable && { circuit_filters: inserter_filters.get(e.entity_number)!.items }) };
    });

    // ------------------------------------------------ what each productivity is made of, for the dialog to show
    const import_speeds: ImportSpeed[] = buildImportSpeeds(
        ids, kept_chests, entity_of, speed_of, data, inputs.research.bonuses, researched.block.base.silos, recipeOfMachine, percent,
    );

    const fluid_machine_layout = new Map(fluid_topology?.machines.map(({ machine_id, direction, mirror }) =>
        [machine_id, { direction, mirror }]));
    const refusal_item = picked ?? O.toNullable(suggestion)?.target.item ?? null;
    const recipes = new Set(listed.machines.map(machine => machine.recipe.name));
    let setpoint_refusal: ImportBuild["setpoint_refusal"];
    for (const recipe of recipes) {
        setpoint_refusal = unsupportedFluidRefusalOf(own(data.recipe, recipe), refusal_item);
        if (setpoint_refusal !== undefined) break;
    }
    const terminals_at_cut = cut !== undefined
        ? terminalsAtCut(lines.section, walk_target, listed, geometry, flows, line_of_piece, belt_ids, belt_places)
        : new Map<string, Map<string, { place: number; lane: number; capacity: number }>>();
    const single_item_lanes = singleItemLanesOf(numbered.lines, listed.belts, singleItemFeeders);
    const unsupported_fuels = unsupportedBurnerFuelsOf(ids.machines, n => entity_of.get(n)!.prototype, proto => own(flows_data.crafting_machines, proto)?.burner_fuels, inputs.machine_fuels);
    const listed_rows = { ...listed, drills: listed.drills?.configs ?? [], chests: listed.chests ?? [] };
    const build: ImportBuild = {
        kind: "build",
        paste_causes: cut === undefined ? [
            ...unknownRecipeCauses(unknownRecipesOf(listed.machines, machine_number, data), world, geometry, flows, flows_data, fluid_topology, paste_notes),
            ...build_entities.flatMap(e => world.entity(e.entity_number)?.prototype === "inserter"
                ? inserter_filters.get(e.entity_number)?.causes ?? [] : []),
            ...flows.mixed_lanes,
        ] : [],
        ...(missing_circuit_recipes.length > 0 && { missing_circuit_recipes }),
        ...(flows.requester_blockers.length > 0 && { requester_blockers: flows.requester_blockers }),
        ...siloBlockersOf(listed_rows, kept_chests, entity_of, data, flows_data),
        ...unsourcedChestsOf({ world, geometry, entity_of, flows, flows_data, inserter_filters, chest_overrides: inputs.chest_overrides, omitted_supplies, omitted_supply_chests, stated_empty_lines, line_of_piece, left_out_inserters: ids.left_out_inserters, held_inserters, not_clocked, quality_module_owners: speeds.quality_module_owners, data }),
        machines: fluid_machine_layout.size > 0 || unsupported_fuels.size > 0
            ? listed.machines.map(machine => ({ ...machine, ...fluid_machine_layout.get(machine.id), ...(unsupported_fuels.has(machine.id) && { fuel: unsupported_fuels.get(machine.id) }) })) : listed.machines,
        drills: listed.drills?.configs ?? [],
        inserters: listed.inserters,
        belts: listed.belts,
        chests: listed.chests ?? [],
        ...(ground_inserters.length > 0 && { ground_inserters }),
        suggested_target: O.toNullable(suggestion),
        ...(needs_product && suggestedSetpointsOf(products, listed.machines, outputs, rest)),
        ...(setpoint_refusal !== undefined && { setpoint_refusal }),
        output_lines: lines.section,
        output_lines_item: lines.section === null || fluid_target ? null : walk_target,
        ...(fluid_products.length > 0 && { fluid_products }),
        ...(fluid_topology && { fluid_topology }),
        copy_offset: geometry.copy_offset.value === null ? null : { x: geometry.copy_offset.value.x, y: geometry.copy_offset.value.y },
        research: researched.block,
        questions,
        notes: notes.list(),
        read: READ_KINDS.filter((kind) => (counts.get(kind) ?? 0) > 0).map((name) => ({ name, count: counts.get(name)! })),
        ignored: [...ignored.entries()].sort((a, b) => compareText(a[0], b[0])).map(([name, count]) => ({ name, count })),
        layout: {
            drop_lanes, drop_positions, output_lines, lines: numbered.lines, drills: numbered.drills,
            inserter_lines: numbered.inserter_lines, belt_touches: numbered.belt_touches, held_back, not_clocked, left_out_drills,
            ...(numbered.route_pieces !== undefined && { route_pieces: numbered.route_pieces }),
            unpaired_output_entrances: lines.unpaired_entrances,
        },
        ...(single_item_lanes.length > 0 && { single_item_lanes }),
        entities: import_entities,
        speeds: import_speeds,
        units: [],
        parts: [],
        removed_entities: [],
        selection: cut === undefined ? null : {
            units: [], parts: [],
            lanes: cut_lanes.map(l => ({
                ...l,
                place: belt_places.get(l.line)!,
                capacity: laneItemsPerSecond(beltSpeedOf(line_of.get(l.line)!.belt_type.value), Math.min(MAX_BELT_STACK_SIZE, laneStackAt(singleItemFeeders, l.line, l.lane, inputs.research.bonuses, belt_of_line.get(l.line) == null || belt_ids.get(belt_of_line.get(l.line)!)?.lane_lines !== null ? inputs.lane_values : undefined))).toDecimal(),
                ...(l.role === "takes" && supplied_lanes.has(`${l.line}:${l.lane}`) && { supply_key: `lane-supply:${l.line}:${l.lane}` }),
                ...(l.item === null && laneSettledEmpty(flows, l.line, l.lane) && { empty: true as const }),
                ...(l.item === null && flows.lanes.some(f => f.line === l.line && f.lane === l.lane && f.awaits_drill_ore) && { awaits_drill_ore: true as const }),
                target: l.role === "drops" && l.item !== null && sameItem(l.item, walk_target),
                ...(l.role === "drops" && terminals_at_cut.has(`${l.line}/${l.lane}`) && {
                    terminal_lanes: [...terminals_at_cut.get(`${l.line}/${l.lane}`)!.values()].sort((a, b) => a.place - b.place || a.lane - b.lane),
                }),
            })),
        },
        whole: null,
    };
    const marks = collectAssemblyMarks({
        ids, kept_inserters, kept_chests, held_inserters, waiting_drills, held_belt_ids,
        listed: { machines: listed.machines, drills: listed.drills?.configs ?? [], belts: listed.belts, chests: listed.chests ?? [] },
        held_back, researched: researched_values,
        auto_remove_cargo, front_end_marks, speed_of, entity_of, ends_of, drill_belts, flows, geometry, paths, copies, arm_lines, asks_sharing_lines,
        asksRate, by_products: by_product_lanes, singleItemFeeders, walked_stacks, walked_items,
        unpaired_entrances: lines.unpaired_entrances, cut_lane_lines: new Set(cut_lanes.map(l => l.line)), inputs, data,
    });
    const beacon_reach = speeds.beacon_reach ?? [];
    const settled = { lanes: flows.settled_lanes, outlets: flows.settled_outlets };
    const extras = { geometry, flows, products, outside_feed_keys: flows.outside_feed_keys, lane_drops: flows.lane_drops, settled, singleItemFeeders, drill_belts, marks, walked_stacks, walked_items, beacon_reach };
    if (cut !== undefined) return { build, all_units: [], ...extras };
    const { units, parts } = partsOf(build, world, geometry, flows, data);
    const offered = new Set(parts.flatMap(part => part.units));
    build.products = productSections(products, units);
    if (build.products.length > 1) for (const product of build.products) for (const unit of product.units) offered.add(unit);
    build.units = units.filter(unit => offered.has(unit.key));
    build.parts = parts;
    return { build, all_units: units, ...extras };
}
