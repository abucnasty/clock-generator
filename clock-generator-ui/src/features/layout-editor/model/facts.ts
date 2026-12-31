import { useMemo } from 'react';
import { isBlockingQuestion, type ItemRef, type LayoutEdit, type RecipeRef } from 'clock-generator/light';
import type { ImportBuild, ImportCutLane, ImportNote, ImportQuestion, ImportSpeed, LayoutBuild, LayoutBuildRead } from 'clock-generator/browser';
import { editedTo } from '@/utils/configForm/layoutForm';
import { beltStatementsIn, contractFieldOf, stateBeltEdit, statedBeltsOf, type BeltPatch, type LaneField, type LaneNumber, type Stated, type StatedBelt } from './belts';
import type { EditorEntity } from './entities';
import { stateEdit } from './statements';

/** The tiles of one belt state different values for a field, as after two belts were joined. The user has to choose one. */
interface BeltConflict {
    kind: 'belt-conflict';
    key: string;
    subject: ImportQuestion['subject'];
    field: LaneField | 'flow_direction';
    values: readonly Stated<unknown>[];
}
/** What the build does not show and the user can say. No clock is made while one that `blocks` is open. */
export type BuildQuestion = (ImportQuestion | BeltConflict) & { blocks: boolean };

/** A number of entities that are used or left out together */
interface BuildSection {
    key: number;
    /** Every entity of it, by entity number */
    entities: readonly number[];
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

/** What the last read says of the build beside its rows. Before the first read all of it is empty. */
export interface BuildFacts {
    questions: readonly BuildQuestion[];
    notes: readonly ImportNote[];
    /** What no answer to a question settles and what keeps the build from a clock, as `pasteBlockers` words it */
    blockers: Required<Pick<ImportBuild, 'missing_circuit_recipes' | 'requester_blockers' | 'silo_blockers' | 'paste_causes'>>;
    /** The recipes to choose from for each machine whose recipe a circuit sets */
    circuit_recipes: ReadonlyMap<number, readonly string[]>;
    /** What is stated and changes nothing, by the name that its field has in the contract */
    unused: readonly { entity_number: number; field: string; lane?: LaneNumber }[];
    sections: readonly BuildSection[];
    /** What the build makes at its ends, each with the entities that this takes */
    products: readonly { item: ItemRef; entities: readonly number[]; unavailable?: 'route' | 'rate' }[];
    /** Null where the whole build is used */
    chosen: ChosenSection | null;
    /** The entities in the area of each beacon, by its entity number */
    reaches: ReadonlyMap<number, readonly number[]>;
    /** The beacons whose area each entity is in */
    reached_by: ReadonlyMap<number, readonly number[]>;
    /** What the speed and the productivity of a machine, a drill or a silo are made of; null for all else, and where it has no row */
    speedPartsOf: (entity: EditorEntity) => Pick<ImportSpeed, 'modules' | 'beacons' | 'productivity'> | null;
    /** The whole belt that an entity is a tile of */
    beltOf: (entity: EditorEntity) => StatedBelt | null;
}

const LIST_OF: Readonly<Partial<Record<EditorEntity['kind'], ImportSpeed['list']>>> = { machine: 'machines', drill: 'drills', chest: 'chests' };

function questionOf(question: LayoutBuildRead['questions'][number]): BuildQuestion {
    if (question.kind !== 'belt-addition') return { ...question, blocks: isBlockingQuestion(question) };
    const { key, subject, field, values } = question;
    return { kind: 'belt-conflict', key, subject, field: contractFieldOf(field), values, blocks: true };
}

function readFactsOf(read: LayoutBuildRead | null): Omit<BuildFacts, 'beltOf'> {
    const { notes = [], units = [], parts = [], products = [], speeds = [], selection, circuit_recipe_choices = [], missing_circuit_recipes = [], requester_blockers = [], silo_blockers = [], paste_causes = [] }: Partial<ImportBuild> = read?.build ?? {};
    const units_by_key = new Map(units.map(({ key, machines, drills, chests, inserters }) => [key, [...machines, ...drills, ...chests, ...inserters]]));
    const entitiesOfUnits = (keys: readonly number[]) => [...new Set(keys.flatMap(key => units_by_key.get(key) ?? []))].sort((a, b) => a - b);
    const speed_of = new Map(speeds.map(({ list, id, ...speed }) => [`${list}:${id}`, speed]));
    const beacons = read?.beacons ?? [];
    const reached_by = new Map<number, number[]>();
    for (const { entity_number, reaches } of beacons) for (const reached of reaches) reached_by.set(reached, [...reached_by.get(reached) ?? [], entity_number]);
    return {
        questions: (read?.questions ?? []).map(questionOf),
        notes,
        blockers: { missing_circuit_recipes, requester_blockers, silo_blockers, paste_causes },
        circuit_recipes: new Map(circuit_recipe_choices.map(({ entity_number, options }) => [entity_number, options])),
        unused: (read?.unused ?? []).map(({ field, ...where }) => ({ ...where, field: contractFieldOf(field) })),
        sections: parts.map(({ key, units: of_part, copies }) => ({ key, entities: entitiesOfUnits(of_part), ...(copies !== undefined && { copies }) })),
        products: products.map(({ item, units: of_product, unavailable }) => ({ item, entities: entitiesOfUnits(of_product), ...(unavailable !== undefined && { unavailable }) })),
        chosen: selection == null ? null
            : { sections: selection.parts, entities: entitiesOfUnits(selection.units), lanes: selection.lanes, ...(selection.product !== undefined && { product: selection.product }) },
        reaches: new Map(beacons.map(({ entity_number, reaches }) => [entity_number, reaches])),
        reached_by,
        speedPartsOf: ({ kind, id }) => speed_of.get(`${LIST_OF[kind]}:${id}`) ?? null,
    };
}

/** The facts of a build by its last read, which can be of the build before the last edit; what the belts state is of the build itself */
export function factsOf(build: LayoutBuild, read: LayoutBuildRead | null): BuildFacts {
    return { ...readFactsOf(read), beltOf: beltFinderOf(statedBeltsOf(beltStatementsIn(build), read)) };
}
const beltFinderOf = (belts: ReadonlyMap<number, StatedBelt>): BuildFacts['beltOf'] => ({ entity_number }) => belts.get(entity_number) ?? null;

/** `factsOf`, with the same object until something in it is new */
export function useBuildFacts(build: LayoutBuild, read: LayoutBuildRead | null): BuildFacts {
    const of_read = useMemo(() => readFactsOf(read), [read]);
    // an edit gives a new build, and most of them state nothing new of a belt
    const statements = useMemo(() => JSON.stringify(beltStatementsIn(build)), [build]);
    const beltOf = useMemo(() => beltFinderOf(statedBeltsOf(JSON.parse(statements) as ReturnType<typeof beltStatementsIn>, read)), [statements, read]);
    return useMemo(() => ({ ...of_read, beltOf }), [of_read, beltOf]);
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
        case 'lane-sharing': return stateBeltEdit(entity_number, { lanes: { 1: { sharing: answer as 'shared' | undefined }, 2: { sharing: answer as 'shared' | undefined } } });
        case 'belt-conflict': return question.field === 'flow_direction' ? stateBeltEdit(entity_number, { flow_direction: answer as BeltPatch['flow_direction'] }) : ofLane(question.field);
    }
}

/** Uses these entities alone, with what they have to make where they can make several items; null uses the whole build again */
export function chooseSectionEdit(section: { entities: readonly number[]; product?: ItemRef } | null): LayoutEdit {
    return ({ section: _before, ...build }) => {
        void _before;
        if (section === null) return editedTo(build);
        const { entities, product } = section;
        return editedTo({ ...build, section: { ...(entities.length > 0 && { entities: [...entities] }), ...(product !== undefined && { product }) } });
    };
}
