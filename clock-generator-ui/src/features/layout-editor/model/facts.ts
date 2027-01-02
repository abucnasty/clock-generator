import { useMemo } from 'react';
import { beltRateHintsOf, isBlockingQuestion, isPositiveRate, sameItem, type BeltRateHints, type ImportList, type ItemRef, type LabelKind, type LayoutEdit, type RecipeRef } from 'clock-generator/light';
import type { Config, DropLane, ImportBuild, ImportCutLane, ImportEntity, ImportNote, ImportQuestion, ImportSpeed, LayoutBuild, LayoutBuildRead, ResearchBonuses, StatedValue } from 'clock-generator/browser';
import { BLUEPRINT_PROMPTS, type BlueprintNoteValues } from '@/utils/blueprintPaste';
import { configToFormData } from '@/utils/configForm/configMapping';
import type { BeltFormData, ChestFormData, DrillFormData, InserterFormData, MachineFormData } from '@/utils/configForm/formData';
import { editedTo } from '@/utils/configForm/layoutForm';
import { entityKindOf } from '@/utils/layoutSizes';
import { highestRoundedRate } from '@/utils/targetRateLimit';
import type { LayoutRead } from '@/worker/layoutTypes';
import { beltStatementsIn, contractFieldOf, laneStatedKeyOf, stateBeltEdit, statedBeltsOf, type BeltPatch, type LaneField, type LaneNumber, type Stated, type StatedBelt } from './belts';
import type { EditorEntity } from './entities';
import type { ProductProblem } from './productText';
import { recordsIn, stateEdit } from './statements';

/** Ground pickup or drop ends of a left-out inserter, with its connected build entity when only one end is on the ground */
export interface GroundInserterEnds {
    end: 'pickup' | 'drop' | 'both';
    chained: boolean;
    connected?: { type: LabelKind; id: number };
}

/** The tiles of one belt state different values for a field, as after two belts were joined. The user has to choose one. */
export interface BeltConflict {
    kind: 'belt-conflict';
    key: string;
    subject: ImportQuestion['subject'];
    field: LaneField | 'flow_direction';
    values: readonly Stated<BuildAnswer>[];
}
/** What the build does not show and the user can say. No clock is made while one that `blocks` is open. */
export type BuildQuestion = (ImportQuestion | BeltConflict) & { blocks: boolean };

/** A group of entities connected by inserters or drills, as the last read found it */
export interface BuildGroup {
    key: number;
    /** The key of the section that holds it */
    section: number;
    /** Number of machines in this group */
    machines: number;
    /** Every entity of it, by entity number */
    entities: readonly number[];
}

/** A number of entities that are used or left out together */
export interface BuildSection {
    key: number;
    /** Every entity of it, by entity number */
    entities: readonly number[];
    /** The groups that make up this section */
    groups: readonly BuildGroup[];
    /** How many copies of one group it has, where they are all the same */
    copies?: number;
}

interface ChosenSection {
    /** The keys of the sections that it is in */
    sections: readonly number[];
    entities: readonly number[];
    product?: ItemRef;
    /** Where items enter or leave it */
    lanes: readonly ImportCutLane[];
}

/** Whether the last read matches the build as it is now, is still running, or ended in an error or refusal */
export type BuildReadState = 'current' | 'reading' | 'failed' | 'refused' | 'problem';

/** What the last read says of the build beside its rows. Before the first read all of it is empty. */
export interface BuildFacts {
    questions: readonly BuildQuestion[];
    notes: readonly ImportNote[];
    /** Entities the import does not read, counted by prototype name */
    ignored: ImportBuild['ignored'];
    /** Read values used to word unread:* import notes; null before the first read */
    note_context: (BlueprintNoteValues & { entities: readonly Pick<ImportEntity, 'entity_number' | 'row'>[] }) | null;
    /** Lanes that carry more than the item they are read with */
    shared_lanes: NonNullable<ImportBuild['shared_lanes']>;
    /** Supply belts and chests of the chosen section touched by left-out machines */
    shared_supply?: NonNullable<ImportBuild['shared_supply']>;
    /** Lanes read with stack size 1 under research that gives larger stacks */
    single_item_lanes: NonNullable<ImportBuild['single_item_lanes']>;
    /** The research bonuses used for the last read; null before the first read */
    research_bonuses: ResearchBonuses | null;
    /** Whether the read of the current build is in, still running, failed or refused */
    read_state: BuildReadState;
    /** Whether the current read is complete and ready (not partial, reading, failed, refused or empty) */
    read_ready?: boolean;
    /** Plain reason when `read_state` is `failed`, `refused` or `problem`; null otherwise */
    read_error: string | null;
    /** What no answer to a question settles and what keeps the build from a clock */
    blockers: Required<Pick<ImportBuild, 'missing_circuit_recipes' | 'requester_blockers' | 'silo_blockers' | 'unsourced_chests' | 'paste_causes' | 'stated_contradictions'>>;
    /** Open circuit-recipe questions outside the chosen section that stay listed without stopping Generate */
    outside_circuit_recipes?: readonly number[];
    /** The recipes to choose from for each machine whose recipe a circuit sets */
    circuit_recipes: ReadonlyMap<number, readonly string[]>;
    /** Blueprint recipe saved alongside `set_recipe: true`, offered first when compatible */
    circuit_blueprint_recipes?: ReadonlyMap<number, RecipeRef>;
    /** Inserters whose filters a circuit sets (from the open build); `true` when a circuit answer is stated, `false` when using the blueprint fallback */
    circuit_filters: ReadonlyMap<number, boolean>;
    /** Chests whose logistic requests a circuit sets (from the open build) */
    circuit_requests: ReadonlySet<number>;
    /** Ground-pickup or ground-drop inserters left out of the clock across the whole build, with their connected end when one exists */
    ground_inserters: ReadonlyMap<number, GroundInserterEnds>;
    /** Chests that inserters take from with no incoming inserter, drill, recycler, active request, or positive infinity stock supplying them */
    unsupplied_chests: ReadonlySet<number>;
    /** Detailed unsourced-chest entry by entity number across the chosen section and excluded whole-build entities */
    unsourced_chest_of?: ReadonlyMap<number, NonNullable<ImportBuild['unsourced_chests']>[number]>;
    /** Chests that an input loader fills; loaders are not modelled as a supply in the clock */
    loader_fed_chests: ReadonlySet<number>;
    /** Whole-build rows when a chosen section excludes entities from `entity.row`; null when no section is chosen or before the first read */
    whole_rows: {
        machines: MachineFormData[];
        drills: DrillFormData[];
        inserters: InserterFormData[];
        belts: BeltFormData[];
        chests: ChestFormData[];
    } | null;
    /** Whole-build rows indexed by row id for O(1) lookups when a chosen section omits an entity. */
    whole_row_index: {
        machines: ReadonlyMap<number, MachineFormData>;
        drills: ReadonlyMap<number, DrillFormData>;
        inserters: ReadonlyMap<number, InserterFormData>;
        belts: ReadonlyMap<number, BeltFormData>;
        chests: ReadonlyMap<number, ChestFormData>;
    } | null;
    /** Held-back rows (open questions / waiting drills) indexed by row id for O(1) lookups. */
    held_back_rows: {
        drills: ReadonlyMap<number, DrillFormData>;
        inserters: ReadonlyMap<number, InserterFormData>;
        belts: ReadonlyMap<number, BeltFormData>;
    } | null;
    /** Held-back belt rows keyed by belt line (`line.first`) for open questions awaiting answers. */
    held_back_belts: ReadonlyMap<number, BeltFormData>;
    /** Stated values from the last read, indexed by entity/line/lane/field (contract field names) for O(1) lookup. */
    stated_map: ReadonlyMap<string, StatedValue>;
    /** Belt line `first` piece entity number for each belt tile entity number. */
    belt_line_of: ReadonlyMap<number, number>;
    /** Researched hand size of each inserter prototype present in the last read. */
    inserter_hands: ReadonlyMap<string, number>;
    /** Prototype name read for each entity number in the last read, used to ignore stale rows/stated values when a number is reused or type changes. */
    read_entity_type_of: ReadonlyMap<number, string>;
    /** What is stated and changes nothing, by the name that its field has in the contract */
    unused: readonly { entity_number: number; field: string; lane?: LaneNumber }[];
    /** Every group of entities connected by inserters or drills, also when the build has only one section */
    groups: readonly BuildGroup[];
    sections: readonly BuildSection[];
    /** What the build makes at its ends, each with the entities that this takes */
    products: readonly { item: ItemRef; entities: readonly number[]; unavailable?: 'route' | 'rate' }[];
    /** Null where the whole build is used */
    chosen: ChosenSection | null;
    /** True when the open build still stores a section choice (also when the last read found no effect) */
    has_section: boolean;
    /** The product stored in the open build's section choice, if any */
    stored_product?: ItemRef | null;
    /** The entity numbers stored in the open build's section choice when non-empty; null otherwise */
    stored_section_entities?: readonly number[] | null;
    /** The item currently set in the open build's setpoint, if any */
    setpoint_item?: ItemRef | null;
    /** Non-null when the open build stores a product choice that the current read could not cut out */
    product_problem?: ProductProblem | null;
    /** Reason the last read could not suggest a setpoint (e.g. unsupported fluid recipe/output); null when none */
    setpoint_refusal?: ImportBuild['setpoint_refusal'] | null;
    /** Suggested setpoint returned by the last read; null when it returned none, undefined before the first read */
    suggested_target?: ImportBuild['suggested_target'];
    /** The entities in the area of each beacon, by its entity number */
    reaches: ReadonlyMap<number, readonly number[]>;
    /** The beacons whose area each entity is in */
    reached_by: ReadonlyMap<number, readonly number[]>;
    /** What the speed, speed bonus, productivity and energy of a machine, a drill or a silo are made of; null for all else, and where it has no row */
    speedPartsOf: (entity: EditorEntity) => Omit<ImportSpeed, 'list' | 'id'> | null;
    /** The whole belt that an entity is a tile of */
    beltOf: (entity: EditorEntity) => StatedBelt | null;
    /** Entity numbers of unpaired underground entrances ending walked output lines */
    unpaired_output_entrances: ReadonlySet<number>;
    /** The belt piece that each inserter drops on and its lane there, in the whole build, also while questions are open */
    drop_lanes: readonly DropLane[];
    /** Drop landings, pre-side-feed inserters, and cross-line belt connections of the modeled unit for at-target belt rates */
    belt_rate_hints?: BeltRateHints;
}

const LIST_OF: Readonly<Partial<Record<EditorEntity['kind'], ImportSpeed['list']>>> = { machine: 'machines', drill: 'drills', chest: 'chests' };
const KIND_OF_LIST: Readonly<Record<ImportList, LabelKind>> = {
    machines: 'machine', drills: 'drill', belts: 'belt', chests: 'chest', inserters: 'inserter',
};

function questionOf(question: LayoutBuildRead['questions'][number]): BuildQuestion {
    if (question.kind !== 'belt-addition') return { ...question, blocks: isBlockingQuestion(question) };
    const { key, subject, field, values } = question;
    return { kind: 'belt-conflict', key, subject, field: contractFieldOf(field), values, blocks: true };
}

function readStatusOf(raw_read: LayoutRead | null, is_empty = false): { read_state: BuildReadState; read_ready: boolean; read_error: string | null } {
    if (is_empty) return { read_state: 'current', read_ready: false, read_error: null };
    if (raw_read === null) return { read_state: 'reading', read_ready: false, read_error: null };
    if (raw_read.kind === 'read') return { read_state: 'current', read_ready: raw_read.status === 'ready', read_error: null };
    if (raw_read.kind === 'failed') return { read_state: 'failed', read_ready: false, read_error: `The build could not be read: ${raw_read.message}` };
    if (raw_read.kind === 'refused') return { read_state: 'refused', read_ready: false, read_error: raw_read.reason };
    return { read_state: 'problem', read_ready: false, read_error: BLUEPRINT_PROMPTS[raw_read.problem].text };
}

function unsuppliedChestsOf(read: LayoutBuildRead | null): ReadonlySet<number> {
    if (read === null) return new Set();
    const unsupplied = new Set<number>();
    const active_entities = new Set(read.build.entities.map(({ entity_number }) => entity_number));
    const checkView = (
        view: Pick<ImportBuild, 'chests' | 'inserters' | 'drills' | 'machines' | 'entities'>,
        skip_active: boolean,
    ) => {
        const entity_by_chest_id = new Map<number, number>();
        for (const entry of view.entities) {
            if (entry.row?.list === 'chests') entity_by_chest_id.set(entry.row.id, entry.entity_number);
        }
        const taken = new Set(view.inserters.filter(({ source }) => source.type === 'chest').map(({ source }) => source.id));
        const supplied = new Set<number>([
            ...view.inserters.filter(({ sink }) => sink.type === 'chest').map(({ sink }) => sink.id),
            ...view.drills.filter(({ target }) => target.type === 'chest').map(({ target }) => target.id),
            ...view.machines.flatMap(({ result_target }) => result_target?.type === 'chest' ? [result_target.id] : []),
        ]);
        for (const chest of view.chests) {
            if (chest.type === 'infinity-chest' && chest.item_filter.some(filter => filter.request_count > 0)) continue;
            if (!taken.has(chest.id) || supplied.has(chest.id)) continue;
            const entity_number = entity_by_chest_id.get(chest.id);
            if (entity_number === undefined) continue;
            if (skip_active && active_entities.has(entity_number)) continue;
            unsupplied.add(entity_number);
        }
    };
    checkView(read.build, false);
    if (read.build.whole != null) checkView(read.build.whole, true);
    for (const { entity_number } of read.build.unsourced_chests ?? []) unsupplied.add(entity_number);
    for (const { entity_number } of read.build.whole?.unsourced_chests ?? []) {
        if (!active_entities.has(entity_number)) unsupplied.add(entity_number);
    }
    for (const entity_number of read.unsupplied_requesters ?? []) unsupplied.add(entity_number);
    return unsupplied;
}

function indexById<Row extends { id: number }>(rows: readonly Row[]): ReadonlyMap<number, Row> {
    return new Map(rows.map(row => [row.id, row]));
}

function buildStatedMap(stated: readonly StatedValue[]): ReadonlyMap<string, StatedValue> {
    const map = new Map<string, StatedValue>();
    for (const entry of stated) {
        if ('lane' in entry) {
            const key = laneStatedKeyOf(entry.line, entry.entity_number, entry.lane, entry.field);
            if (!map.has(key)) map.set(key, entry);
        } else if (entry.field === 'flow_direction') {
            const key = entry.line !== undefined
                ? `belt:${entry.line}:flow_direction`
                : `belt_tile:${entry.entity_number}:flow_direction`;
            if (!map.has(key)) map.set(key, entry);
        } else {
            map.set(`entity:${entry.entity_number}:${entry.field}`, entry);
        }
    }
    return map;
}

function formRowsOf(part: {
    machines: ImportBuild['machines'];
    drills: readonly (Omit<ImportBuild['drills'][number], 'mined_item_name'> & { mined_item_name: ImportBuild['drills'][number]['mined_item_name'] | null })[];
    inserters: ImportBuild['inserters'];
    belts: ImportBuild['belts'];
    chests: ImportBuild['chests'];
}) {
    const mapped = configToFormData({
        setpoint: { item: { name: '', quality: 'normal' }, items_per_second: 1, copies: 1 },
        machines: part.machines,
        drills: { configs: part.drills as ImportBuild['drills'] },
        inserters: part.inserters,
        belts: part.belts,
        chests: part.chests,
    } as Config, 'blueprint');
    return {
        machines: mapped.machines,
        inserters: mapped.inserters,
        belts: mapped.belts,
        chests: mapped.chests,
        drills: mapped.drills?.configs ?? [],
    };
}

/** Map from entity number to prototype name in the last read (whole build when a section is chosen). */
export function readEntityTypeMapOf(read: LayoutBuildRead | null): ReadonlyMap<number, string> {
    if (read === null) return new Map();
    const entities = read.build.whole?.entities ?? read.build.entities;
    return new Map(entities.map(({ entity_number, name }) => [entity_number, name]));
}

function readFactsOf(read: LayoutBuildRead | null, raw_read: LayoutRead | null = read, is_empty = false): Omit<BuildFacts, 'beltOf' | 'has_section' | 'stored_product' | 'stored_section_entities' | 'product_problem' | 'circuit_filters' | 'circuit_requests'> {
    const {
        notes = [], ignored = [], shared_lanes = [], shared_supply = [], single_item_lanes = [], research, units = [], parts = [], products = [], speeds = [], selection,
        circuit_recipe_choices = [], missing_circuit_recipes = [], requester_blockers = [], silo_blockers = [], unsourced_chests = [], paste_causes = [],
        stated_contradictions = [], ground_inserters: read_ground_inserters = [], whole, layout,
    }: Partial<ImportBuild> = read?.build ?? {};
    const all_ground_inserters = whole?.ground_inserters ?? read_ground_inserters;
    const whole_rows: BuildFacts['whole_rows'] = whole == null ? null : formRowsOf(whole);
    const whole_row_index: BuildFacts['whole_row_index'] = whole_rows === null ? null : {
        machines: indexById(whole_rows.machines),
        drills: indexById(whole_rows.drills),
        inserters: indexById(whole_rows.inserters),
        belts: indexById(whole_rows.belts),
        chests: indexById(whole_rows.chests),
    };
    const held_back_rows: BuildFacts['held_back_rows'] = read === null ? null : (() => {
        const merge = <Row extends { id: number }>(whole_list: readonly Row[], chosen_list: readonly Row[]): ReadonlyMap<number, Row> => {
            const map = new Map<number, Row>();
            for (const row of whole_list) map.set(row.id, row);
            for (const row of chosen_list) map.set(row.id, row);
            return map;
        };
        const chosen_hb = layout?.held_back;
        const whole_hb = whole?.layout.held_back;
        const whole_form = whole_hb === undefined ? { drills: [], inserters: [], belts: [] }
            : formRowsOf({ machines: [], chests: [], drills: whole_hb.drills, inserters: whole_hb.inserters, belts: whole_hb.belts });
        const chosen_form = chosen_hb === undefined ? { drills: [], inserters: [], belts: [] }
            : formRowsOf({ machines: [], chests: [], drills: chosen_hb.drills, inserters: chosen_hb.inserters, belts: chosen_hb.belts });
        return {
            drills: merge(whole_form.drills, chosen_form.drills),
            inserters: merge(whole_form.inserters, chosen_form.inserters),
            belts: merge(whole_form.belts, chosen_form.belts),
        };
    })();
    const held_back_belts = new Map<number, BeltFormData>();
    const addHeldBack = (
        belts: readonly ImportBuild['belts'][number][] | undefined,
        lines: readonly ImportBuild['layout']['lines'][number][] | undefined,
    ) => {
        if (!belts || belts.length === 0 || !lines || lines.length === 0) return;
        const first_of_place = new Map(lines.map(line => [line.place, line.first]));
        const converted = formRowsOf({ machines: [], drills: [], inserters: [], belts: [...belts], chests: [] }).belts;
        for (const belt of converted) {
            const first = first_of_place.get(belt.id);
            if (first !== undefined) held_back_belts.set(first, belt);
        }
    };
    addHeldBack(whole?.layout.held_back.belts, whole?.layout.lines);
    addHeldBack(read?.build.layout.held_back.belts, read?.build.layout.lines);
    const stated_map = buildStatedMap(read?.stated ?? []);
    const belt_line_of = new Map((read?.belt_tiles ?? []).map(({ entity_number, line }) => [entity_number, line]));
    const inserter_hands = new Map(Object.entries(read?.inserter_hands ?? {}));
    const read_entity_type_of = readEntityTypeMapOf(read);
    const note_context: BuildFacts['note_context'] = read === null ? null : {
        copy_offset: read.build.copy_offset,
        belts: read.build.belts,
        inserters: read.build.inserters,
        chests: read.build.chests,
        layout: { lines: read.build.layout.lines },
        entities: read.build.entities,
    };
    const groups: BuildGroup[] = units.map(({ key, part, machines, drills, chests, inserters }) => ({
        key,
        section: part,
        machines: machines.length,
        entities: [...new Set([...machines, ...drills, ...chests, ...inserters])].sort((a, b) => a - b),
    }));
    const groups_by_key = new Map(groups.map(group => [group.key, group]));
    const entitiesOfUnits = (keys: readonly number[]) => [...new Set(keys.flatMap(key => groups_by_key.get(key)?.entities ?? []))].sort((a, b) => a - b);
    const speed_of = new Map(speeds.map(({ list, id, ...speed }) => [`${list}:${id}`, speed]));
    const unpaired_output_entrances = new Set(read?.build.layout.unpaired_output_entrances ?? []);
    const beacons = read?.beacons ?? [];
    const reached_by = new Map<number, number[]>();
    for (const { entity_number, reaches } of beacons) for (const reached of reaches) reached_by.set(reached, [...reached_by.get(reached) ?? [], entity_number]);
    const active_entities = new Set((read?.build.entities ?? []).map(({ entity_number }) => entity_number));
    const unsourced_chest_of = new Map<number, NonNullable<ImportBuild['unsourced_chests']>[number]>();
    for (const entry of unsourced_chests) unsourced_chest_of.set(entry.entity_number, entry);
    for (const entry of whole?.unsourced_chests ?? []) {
        if (!active_entities.has(entry.entity_number) && !unsourced_chest_of.has(entry.entity_number)) {
            unsourced_chest_of.set(entry.entity_number, entry);
        }
    }
    const blocking_circuit_set = new Set(missing_circuit_recipes);
    const outside_circuit_recipes = (whole?.missing_circuit_recipes ?? []).filter(entity_number => !blocking_circuit_set.has(entity_number));
    const { read_state, read_ready, read_error } = readStatusOf(raw_read, is_empty);
    return {
        questions: (read?.questions ?? []).map(questionOf),
        notes,
        ignored,
        note_context,
        shared_lanes,
        ...(shared_supply.length > 0 && { shared_supply }),
        single_item_lanes,
        research_bonuses: research?.bonuses ?? null,
        read_state,
        read_ready,
        read_error,
        blockers: { missing_circuit_recipes, requester_blockers, silo_blockers, unsourced_chests, paste_causes, stated_contradictions },
        ...(outside_circuit_recipes.length > 0 && { outside_circuit_recipes }),
        circuit_recipes: new Map(circuit_recipe_choices.map(({ entity_number, options }) => [entity_number, options])),
        circuit_blueprint_recipes: new Map(circuit_recipe_choices.flatMap(({ entity_number, blueprint_recipe }) =>
            blueprint_recipe === undefined ? [] : [[entity_number, blueprint_recipe] as const])),
        ground_inserters: new Map(all_ground_inserters.map(({ entity_number, end, chained, connected }) => [
            entity_number,
            { end, chained, ...(connected !== undefined && { connected: { type: KIND_OF_LIST[connected.list], id: connected.id } }) },
        ])),
        unsupplied_chests: unsuppliedChestsOf(read),
        unsourced_chest_of,
        loader_fed_chests: new Set(read?.loader_fed_chests ?? []),
        whole_rows,
        whole_row_index,
        held_back_rows,
        held_back_belts,
        stated_map,
        belt_line_of,
        inserter_hands,
        read_entity_type_of,
        unused: (read?.stated ?? [])
            .filter(entry => entry.state === 'unused' && entry.field !== 'override_stack_size')
            .map(entry => ({
                entity_number: entry.entity_number,
                field: contractFieldOf(entry.field),
                ...('lane' in entry && { lane: entry.lane }),
            })),
        groups,
        sections: parts.map(({ key, units: of_part, copies }) => ({
            key,
            entities: entitiesOfUnits(of_part),
            groups: of_part.flatMap(unit_key => groups_by_key.get(unit_key) ?? []),
            ...(copies !== undefined && { copies }),
        })),
        products: products.map(({ item, units: of_product, unavailable }) => ({ item, entities: entitiesOfUnits(of_product), ...(unavailable !== undefined && { unavailable }) })),
        chosen: selection == null ? null
            : { sections: selection.parts, entities: entitiesOfUnits(selection.units), lanes: selection.lanes, ...(selection.product !== undefined && { product: selection.product }) },
        reaches: new Map(beacons.map(({ entity_number, reaches }) => [entity_number, reaches])),
        reached_by,
        speedPartsOf: ({ entity_number, prototype, kind, id }) => {
            const prev = read_entity_type_of.get(entity_number);
            if (prev !== undefined && prev !== prototype) return null;
            return speed_of.get(`${LIST_OF[kind]}:${id}`) ?? null;
        },
        unpaired_output_entrances,
        drop_lanes: (whole?.layout ?? layout)?.drop_lanes ?? [],
        belt_rate_hints: read === null ? undefined : beltRateHintsOf(read.build),
        setpoint_refusal: read?.build.setpoint_refusal ?? null,
        suggested_target: read === null ? undefined : read.build.suggested_target,
    };
}

const hasSectionIn = (build: LayoutBuild): boolean => (build.section?.entities?.length ?? 0) > 0 || build.section?.product !== undefined;
const storedProductIn = (build: LayoutBuild): ItemRef | null => build.section?.product ?? null;
const storedSectionEntitiesIn = (build: LayoutBuild): readonly number[] | null =>
    build.section?.entities !== undefined && build.section.entities.length > 0 ? build.section.entities : null;
const setpointItemIn = (build: LayoutBuild): ItemRef | null => build.setpoint.item ?? null;

/** Non-null when a stored product choice in `build.section.product` was not cut out by `read`. */
export function productProblemOf(build: LayoutBuild, read: LayoutBuildRead | null, after_edit = false): ProductProblem | null {
    const stored = build.section?.product;
    if (stored === undefined || read === null) return null;
    if (sameItem(read.build.selection?.product, stored)) return null;
    const in_section = (build.section?.entities?.length ?? 0) > 0;
    // When a section narrows to a single product matching the stored choice, the engine drops `sectionProduct` cleanly.
    if (
        in_section
        && read.build.selection != null
        && read.build.products?.length === 1
        && sameItem(read.build.products[0].item, stored)
        && read.build.products[0].unavailable === undefined
    ) {
        return null;
    }
    const matched = read.build.products?.find(product => sameItem(product.item, stored));
    return { item: stored, reason: matched?.unavailable ?? 'missing', in_section, after_edit };
}

/** Suggested setpoint values returned by a successful product probe. */
export interface ProductSuggestion {
    items_per_second: number;
    copies: number;
    copy_offset?: { x: number; y: number };
}

/** Result of probing `layout-read` for a candidate product choice before editing the build. */
export type ProductProbeResult =
    | { kind: 'ok'; suggested: ProductSuggestion }
    | { kind: 'unavailable'; reason: 'route' | 'rate' | 'missing' | 'error'; message?: string };

/** Builds the candidate `LayoutBuild` for probing a product choice with `layout-read` and no setpoint item. */
export function productProbeBuild(build: LayoutBuild, product: ItemRef): LayoutBuild {
    const present = new Set(build.entities.map(({ entity_number }) => entity_number));
    const entities = [...new Set(build.section?.entities ?? [])].filter(number => present.has(number)).sort((a, b) => a - b);
    const { copy_offset } = build.setpoint;
    return {
        ...build,
        section: { ...(entities.length > 0 && { entities }), product },
        setpoint: {
            item: null,
            items_per_second: build.setpoint.items_per_second,
            copies: build.setpoint.copies,
            ...(copy_offset !== undefined && { copy_offset }),
        },
    };
}

/** Accepts a probed product only when `read.build.selection.product` matches it with a positive suggested target. */
export function productProbeResultOf(outcome: LayoutRead, product: ItemRef, build: LayoutBuild): ProductProbeResult {
    if (outcome.kind === 'failed') return { kind: 'unavailable', reason: 'error', message: outcome.message };
    if (outcome.kind === 'refused') return { kind: 'unavailable', reason: 'error', message: outcome.reason };
    if (outcome.kind === 'problem') return { kind: 'unavailable', reason: 'error', message: BLUEPRINT_PROMPTS[outcome.problem].text };
    const suggested_target = outcome.build.suggested_target;
    if (
        sameItem(outcome.build.selection?.product, product)
        && suggested_target !== null
        && sameItem(suggested_target.target.item, product)
        && suggested_target.target.items_per_second > 0
    ) {
        const copies = build.setpoint.copies;
        const items_per_second = highestRoundedRate(suggested_target.target.items_per_second * copies);
        if (items_per_second > 0) {
            const copy_offset = build.setpoint.copy_offset ?? suggested_target.target.copy_offset;
            return {
                kind: 'ok',
                suggested: {
                    items_per_second,
                    copies,
                    ...(copy_offset !== undefined && { copy_offset: { x: copy_offset.x, y: copy_offset.y } }),
                },
            };
        }
        return { kind: 'unavailable', reason: 'rate' };
    }
    const matched = outcome.build.products?.find(candidate => sameItem(candidate.item, product));
    return { kind: 'unavailable', reason: matched?.unavailable ?? 'missing' };
}

/** Commits a verified product choice with its section scope, setpoint item, and rate (keeping a positive typed rate when the item stays the same) as one step of Undo. */
export function chooseProductEdit(product: ItemRef, suggested: ProductSuggestion): LayoutEdit {
    return (build) => {
        const present = new Set(build.entities.map(({ entity_number }) => entity_number));
        const entities = [...new Set(build.section?.entities ?? [])].filter(number => present.has(number)).sort((a, b) => a - b);
        const keep_rate = build.setpoint.item !== null
            && sameItem(build.setpoint.item, product)
            && isPositiveRate(build.setpoint.items_per_second);
        return editedTo({
            ...build,
            section: { ...(entities.length > 0 && { entities }), product },
            setpoint: {
                item: product,
                items_per_second: keep_rate ? build.setpoint.items_per_second : suggested.items_per_second,
                copies: suggested.copies,
                ...(suggested.copy_offset !== undefined && { copy_offset: suggested.copy_offset }),
            },
        });
    };
}

/** Removes the stored product choice while keeping any stored section entity scope. */
export function clearProductChoiceEdit(): LayoutEdit {
    return ({ section, ...build }) => {
        const present = new Set(build.entities.map(({ entity_number }) => entity_number));
        const entities = [...new Set(section?.entities ?? [])].filter(number => present.has(number)).sort((a, b) => a - b);
        return editedTo(entities.length > 0 ? { ...build, section: { entities } } : build);
    };
}

const circuitFilterEntriesIn = (build: LayoutBuild): [number, boolean][] =>
    recordsIn(build)
        .filter(record => entityKindOf(record.prototype) === 'inserter' && record.circuit_set?.filters !== undefined)
        .map(record => [record.entity_number, record.circuit_set!.filters !== null]);
const circuitRequestNumbersIn = (build: LayoutBuild): number[] =>
    recordsIn(build)
        .filter(record => entityKindOf(record.prototype) === 'chest' && record.circuit_set?.requests === true)
        .map(record => record.entity_number);

/** Whether the open build has no entities on the grid (new empty layout or all entities removed). */
export const isEmptyBuild = (build: LayoutBuild): boolean => build.entities.length === 0;

/** The facts of a build by its last read, which can be of the build before the last edit; what the belts state is of the build itself */
export function factsOf(build: LayoutBuild, read: LayoutBuildRead | null, after_edit = false): BuildFacts {
    const is_empty = build.entities.length === 0;
    const effective = is_empty ? null : read;
    return {
        ...readFactsOf(effective, effective, is_empty),
        circuit_filters: new Map(circuitFilterEntriesIn(build)),
        circuit_requests: new Set(circuitRequestNumbersIn(build)),
        has_section: hasSectionIn(build),
        stored_product: storedProductIn(build),
        stored_section_entities: storedSectionEntitiesIn(build),
        setpoint_item: setpointItemIn(build),
        product_problem: productProblemOf(build, effective, after_edit),
        beltOf: beltFinderOf(statedBeltsOf(beltStatementsIn(build), effective)),
    };
}
const beltFinderOf = (belts: ReadonlyMap<number, StatedBelt>): BuildFacts['beltOf'] => ({ entity_number }) => belts.get(entity_number) ?? null;

/** `factsOf`, with the same object until something in it is new */
export function useBuildFacts(build: LayoutBuild, read: LayoutBuildRead | null, raw_read: LayoutRead | null = read, after_edit = false): BuildFacts {
    const is_empty = build.entities.length === 0;
    const effective_read = is_empty ? null : read;
    const of_read = useMemo(() => readFactsOf(effective_read, effective_read, is_empty), [effective_read, is_empty]);
    const status = useMemo(() => readStatusOf(raw_read, is_empty), [raw_read, is_empty]);
    const has_section = hasSectionIn(build);
    const stored_product = storedProductIn(build);
    const stored_section_entities = storedSectionEntitiesIn(build);
    const setpoint_item = setpointItemIn(build);
    const current_read = !is_empty && raw_read?.kind === 'read' ? raw_read : null;
    const product_problem = useMemo(() => productProblemOf(build, current_read, after_edit), [build, current_read, after_edit]);
    const circuit_entries = useMemo(() => JSON.stringify(circuitFilterEntriesIn(build)), [build]);
    const circuit_filters = useMemo(
        () => new Map(JSON.parse(circuit_entries) as [number, boolean][]),
        [circuit_entries],
    );
    const circuit_request_entries = useMemo(() => JSON.stringify(circuitRequestNumbersIn(build)), [build]);
    const circuit_requests = useMemo(
        () => new Set(JSON.parse(circuit_request_entries) as number[]),
        [circuit_request_entries],
    );
    // an edit gives a new build, and most of them state nothing new of a belt
    const statements = useMemo(() => JSON.stringify(beltStatementsIn(build)), [build]);
    const beltOf = useMemo(() => beltFinderOf(statedBeltsOf(JSON.parse(statements) as ReturnType<typeof beltStatementsIn>, effective_read)), [statements, effective_read]);
    return useMemo(
        () => ({ ...of_read, ...status, circuit_filters, circuit_requests, has_section, stored_product, stored_section_entities, setpoint_item, product_problem, beltOf }),
        [of_read, status, circuit_filters, circuit_requests, has_section, stored_product, stored_section_entities, setpoint_item, product_problem, beltOf],
    );
}

export type BuildAnswer = ItemRef | RecipeRef | string | number | null | undefined;

/** Says what a question asks, as a statement like all others: an item, a rate, or one of its ways. `undefined` takes it back. */
export function answerEdit(question: BuildQuestion, answer: BuildAnswer): LayoutEdit {
    const { entity_number, lane } = question.subject;
    const ofLane = (field: LaneField): LayoutEdit => stateBeltEdit(entity_number, { lanes: { [lane ?? 1]: { [field]: answer } } });
    switch (question.kind) {
        case 'drill-ore': return stateEdit([entity_number], { ore: answer as ItemRef | undefined });
        case 'output-end': return stateEdit([entity_number], { output_end: answer as 'drain' | 'shut' | undefined });
        case 'lane-item': return ofLane('item');
        case 'lane-export': return ofLane('secondary_setpoint');
        // one question for both lanes
        case 'lane-sharing': return stateBeltEdit(entity_number, { lanes: { 1: { sharing: answer as 'shared' | 'per_copy' | undefined }, 2: { sharing: answer as 'shared' | 'per_copy' | undefined } } });
        case 'belt-conflict': return question.field === 'flow_direction' ? stateBeltEdit(entity_number, { flow_direction: answer as BeltPatch['flow_direction'] }) : ofLane(question.field);
    }
}

/** Uses these entities alone (keeping only those present in the open build), with what they have to make where they can make several items; null uses the whole build again */
export function chooseSectionEdit(section: { entities: readonly number[]; product?: ItemRef } | null): LayoutEdit {
    return ({ section: _before, ...build }) => {
        void _before;
        if (section === null) return editedTo(build);
        const present = new Set(build.entities.map(({ entity_number }) => entity_number));
        const entities = [...new Set(section.entities)].filter(number => present.has(number)).sort((a, b) => a - b);
        const { product } = section;
        if (entities.length === 0 && product === undefined) return editedTo(build);
        return editedTo({ ...build, section: { ...(entities.length > 0 && { entities }), ...(product !== undefined && { product }) } });
    };
}

/**
 * Adds entities to the open build's current chosen section, reading `build.section` and `build.entities` directly so
 * chained edits before a read never lose an earlier addition or write a removed entity number. Leaves product-filtered
 * choices unchanged so an addition cannot silently replace the chosen product or leave the added entity excluded.
 */
export function addToSectionEdit(to_add: readonly number[], facts?: Pick<BuildFacts, 'groups'>): LayoutEdit {
    return (build) => {
        const before = build.section;
        if (before === undefined || before.product !== undefined) return editedTo(build);
        const { section: _before, ...rest } = build;
        void _before;
        const present = new Set(rest.entities.map(({ entity_number }) => entity_number));
        const next = new Set([...before.entities ?? [], ...to_add].filter(number => present.has(number)));
        if (next.size === 0) return editedTo(rest);
        const groups = facts?.groups ?? [];
        const covers_all = groups.length > 0 && groups.every(group => {
            const live = group.entities.filter(number => present.has(number));
            return live.length === 0 || live.some(number => next.has(number));
        });
        if (covers_all) return editedTo(rest);
        return editedTo({
            ...rest,
            section: { entities: [...next].sort((a, b) => a - b) },
        });
    };
}
