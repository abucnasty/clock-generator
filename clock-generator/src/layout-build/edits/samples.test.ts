// Edits of every sample build: what is left reads as a fresh paste of it does, and no number or addition that a user saw changes.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { DATA, encode, expectOneNumber, importOf, inPasteNumbers, RESEARCH, readStored, saved, settle, takenOf, withoutLabels, type Raw } from "../../../tests/import/layout-builds";
import type { ImportInputs } from "../../import";
import { answersOf, type Addition } from "../answers";
import type { LayoutBuildRead } from "../read";
import type { LayoutBuild } from "../schema";
import { setBeltAdditions, setEntityAdditions } from "./additions";
import { removeBeltLine, setBeltLine } from "./belt-line";
import { statementsOf, type Statement } from "./belt-statements";
import { drawBelt } from "./draw-belt";
import { editDataOf } from "./edit-data";
import { copyEntities, moveEntities, placeEntities, removeEntities, turnEntities } from "./entities";
import { setModules } from "./modules";
import { editInOneStep } from "./one-step";
import type { Edited, LayoutEdit } from "./types";
import { setValues } from "./values";

const SAMPLES = path.resolve(__dirname, "../../../resources/config-samples");
const samples = (fs.readdirSync(SAMPLES, { recursive: true }) as string[]).filter(file => /\.(scaffold|blueprint)$/.test(file)).sort();
const EDIT_DATA = editDataOf(DATA);
const typeOf = (name: string) => EDIT_DATA[name]?.type;

type Entity = Raw & { entity_number: number; name: string; position: { x: number; y: number } };
const entitiesOf = ({ blueprint }: LayoutBuild) => blueprint.entities as Entity[];

function deepFreeze<Value>(value: Value): Value {
    if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const one of Object.values(value)) deepFreeze(one);
    }
    return value;
}

type Roll = (sides: number) => number;
function rollsOf(seed: number): Roll {
    let state = seed;
    return sides => {
        state = (state * 48271) % 2147483647;
        return state % sides;
    };
}

/** What an edit may change besides the entities: the additions of these entities, those of a belt, or the lanes of a reversed belt */
interface Planned { edit: LayoutEdit; additions?: number[]; belt?: number; reversed?: number }

const IRON = { name: "iron-plate", quality: "normal" as const };

/** One edit of each kind on entities that the roll picks */
const KINDS: Readonly<Record<string, (entities: readonly Entity[], roll: Roll) => Planned | undefined>> = (() => {
    const pick = (entities: readonly Entity[], roll: Roll, ...types: string[]) => {
        const some = types.length === 0 ? entities : entities.filter(({ name }) => types.includes(typeOf(name)!));
        return some.length === 0 ? undefined : some[roll(some.length)];
    };
    /** A few entities near one */
    const group = (entities: readonly Entity[], roll: Roll) => {
        const { position: { x, y } } = pick(entities, roll)!;
        const reach = 1 + roll(5);
        return entities.filter(({ position }) => Math.abs(position.x - x) <= reach && Math.abs(position.y - y) <= reach).map(entity => entity.entity_number);
    };
    const step = (roll: Roll) => ({ x: roll(5) - 2, y: roll(5) - 2 });
    const BELT_TYPES = ["transport-belt", "underground-belt", "splitter"];
    return {
        place: (entities, roll) => {
            const { position: { x, y } } = pick(entities, roll)!;
            return { edit: placeEntities([{ name: ["fast-inserter", "transport-belt", "steel-chest"][roll(3)], position: { x: Math.floor(x) + roll(9) - 3.5, y: Math.floor(y) + roll(9) - 3.5 }, direction: 4 * roll(4) }]) };
        },
        draw: (entities, roll) => {
            const { x, y } = pick(entities, roll, "transport-belt")?.position ?? { x: 0.5, y: 0.5 };
            const [first, second] = [1 + roll(3), 1 + roll(3)];
            const start = { x: Math.floor(x), y: Math.floor(y) };
            return { edit: drawBelt("fast-transport-belt", [...Array.from({ length: first }, (_, index) => ({ x: start.x + index, y: start.y })), ...Array.from({ length: second }, (_, index) => ({ x: start.x + first - 1, y: start.y + index + 1 }))]) };
        },
        remove: (entities, roll) => ({ edit: removeEntities([pick(entities, roll)!.entity_number]) }),
        "remove a belt piece": (entities, roll) => {
            const piece = pick(entities, roll, ...BELT_TYPES);
            return piece && { edit: removeEntities([piece.entity_number]) };
        },
        "remove a group": (entities, roll) => ({ edit: removeEntities(group(entities, roll)) }),
        move: (entities, roll) => ({ edit: moveEntities([pick(entities, roll)!.entity_number], { by: step(roll), quarter_turns: roll(3) - 1 }) }),
        "move a group away": (entities, roll) => ({ edit: moveEntities(group(entities, roll), { by: { x: 300, y: 7 }, quarter_turns: roll(4) }) }),
        turn: (entities, roll) => ({ edit: turnEntities([pick(entities, roll)!.entity_number], 1 + roll(3)) }),
        "turn all": (entities, roll) => ({ edit: turnEntities(entities.map(entity => entity.entity_number), 1 + roll(3)) }),
        copy: (entities, roll) => ({ edit: copyEntities(group(entities, roll), { by: { x: -300, y: roll(5) }, quarter_turns: roll(4) }) }),
        "change a machine": (entities, roll) => {
            const machine = pick(entities, roll, "assembling-machine");
            return machine && { edit: setValues([machine.entity_number], [{ quality: "rare" }, { recipe: "iron-gear-wheel" }, { recipe: undefined }][roll(3)]) };
        },
        "change an inserter": (entities, roll) => {
            const inserter = pick(entities, roll, "inserter");
            return inserter && { edit: setValues([inserter.entity_number], [{ name: "stack-inserter" }, { override_stack_size: 2 }, { quality: undefined }, { use_filters: true, filters: [{ index: 1, name: "iron-plate" }] }][roll(4)]) };
        },
        modules: (entities, roll) => {
            const machine = pick(entities, roll, "assembling-machine", "furnace", "mining-drill", "beacon");
            return machine && { edit: setModules([machine.entity_number], [{ name: "speed-module", quality: "normal" as const }, null].slice(roll(2))) };
        },
        "change a belt": (entities, roll) => {
            const piece = pick(entities, roll, ...BELT_TYPES);
            return piece && { edit: setBeltLine(piece.entity_number, { name: ["express-transport-belt", "turbo-transport-belt"][roll(2)] }) };
        },
        "reverse a belt": (entities, roll) => {
            const piece = pick(entities, roll, ...BELT_TYPES);
            return piece && { edit: setBeltLine(piece.entity_number, { reverse: true }), reversed: piece.entity_number };
        },
        "remove a belt": (entities, roll) => {
            const piece = pick(entities, roll, ...BELT_TYPES);
            return piece && { edit: removeBeltLine(piece.entity_number) };
        },
        "add to a machine": (entities, roll) => {
            const machine = pick(entities, roll, "assembling-machine", "furnace");
            return machine && { edit: setEntityAdditions([machine.entity_number], { crafting_speed: 1 + roll(9) }), additions: [machine.entity_number] };
        },
        "add to a belt": (entities, roll) => {
            const piece = pick(entities, roll, "transport-belt");
            const lane = [{ supply_rate: 5 }, { lane_end: "dead_end" as const }, { item: IRON, export_rate: 7 }][roll(3)];
            return piece && { edit: setBeltAdditions(piece.entity_number, { [`lane_${1 + roll(2)}`]: lane, flow_direction: ([0, 4, 8, 12] as const)[roll(4)] }), belt: piece.entity_number };
        },
    };
})();

const taken_kinds = new Set<string>();

/** The text of a build's blueprint with a circuit in place of each entry of `circuit_set` */
function textOf({ blueprint, circuit_set = {} }: LayoutBuild): string {
    const flags = { recipe: "set_recipe", filters: "circuit_set_filters", requests: "set_requests", enabled: "circuit_enabled" };
    const wires = [...(blueprint.wires as unknown[] | undefined) ?? [], ...Object.keys(circuit_set).map(entity => [Number(entity), 1, Number(entity), 1])];
    return encode({ ...blueprint, ...(wires.length > 0 && { wires }), entities: (blueprint.entities as Entity[]).map(entity => {
        const kinds = circuit_set[entity.entity_number];
        return kinds === undefined ? entity : { ...entity, control_behavior: Object.fromEntries(kinds.map(kind => [flags[kind], true])) };
    }) });
}

const ANSWERED: readonly string[] = ["item", "export_rate"];

/** What an import of a paste can be told of the additions: its answers, for the belts by their first piece */
function inputsOf({ additions, setpoint }: LayoutBuild, { belt_tiles }: LayoutBuildRead): ImportInputs {
    const line_of = new Map(belt_tiles.map(({ entity_number, line }) => [entity_number, line]));
    const stated = new Map<string, Statement & { conflict?: boolean }>();
    for (const statement of statementsOf(additions?.belts)) {
        const at = line_of.get(statement.at)!;
        const key = `${at}:${statement.lane}:${statement.field}`;
        const conflict = stated.has(key) && (stated.get(key)!.conflict === true || JSON.stringify(stated.get(key)!.value) !== JSON.stringify(statement.value));
        stated.set(key, { ...statement, at, conflict });
    }
    const agreed = [...stated.values()].filter(({ conflict }) => !conflict);
    const sharing = agreed.filter(({ field, lane, at, value }) => field === "sharing" && lane === 1 && stated.get(`${at}:2:sharing`)?.value === value);
    const entities = Object.entries(additions?.entities ?? {});
    const answered = entities.flatMap(([at, addition]) => Object.entries(addition).map(([field, value]) => ({ on: "entity", at: Number(at), field, value })));
    return {
        research: RESEARCH, setpoint: { copies: setpoint.copies },
        answers: {
            ...answersOf([...answered, ...agreed.filter(({ field }) => ANSWERED.includes(field)).map(statement => ({ on: "lane", ...statement }))] as Addition[]),
            ...Object.fromEntries(sharing.map(({ at, value }) => [`lane-sharing:${at}`, value as string])),
        },
        circuit_recipes: Object.fromEntries(entities.flatMap(([at, { recipe }]) => recipe === undefined ? [] : [[at, recipe]])),
        inserterFilters: Object.fromEntries(entities.flatMap(([at, { filters }]) => filters === undefined ? [] : [[at, filters]])),
    };
}

/** The picture without the numbers of the rows: `expectOneNumber` compares those with the table */
const pictureOf = ({ layout: { held_back: _held_back, ...layout } }: { layout: LayoutBuildRead["build"]["layout"] }): unknown =>
    JSON.parse(JSON.stringify(layout, (key, value) => ["id", "belt", "drill", "place", "label"].includes(key) ? undefined : value));

/** The rows, the questions and the picture are those of a paste of the blueprint that the edit left */
function expectAsPasted(build: LayoutBuild, read: LayoutBuildRead): void {
    const text = textOf(build);
    const inputs = inputsOf(build, read);
    const pasted = importOf(text, inputs);
    // a paste keeps the answers that it uses, and a build all that was added
    const { additions, circuit_set } = saved(text, inputs, pasted);
    expect(circuit_set).toEqual(build.circuit_set);
    const { additions: _additions, ...bare } = build;
    const as_pasted = isDeepStrictEqual(additions, build.additions) ? read : readStored({ ...bare, ...(additions && { additions }) });
    expect(withoutLabels(inPasteNumbers(as_pasted.build, pasted).taken)).toEqual(withoutLabels(takenOf(pasted)));
    expect(pictureOf(as_pasted.build)).toEqual(pictureOf(pasted));
    // the paste saved with every addition and number of the edited build, also those that a paste cannot take
    const { additions: _of_paste, numbers: _numbers, ...fresh } = saved(text, inputs, pasted);
    const again = readStored({ ...fresh, setpoint: build.setpoint, ...(build.additions && { additions: build.additions }), ...(build.numbers && { numbers: build.numbers }) });
    expect(takenOf(again.build)).toEqual(takenOf(read.build));
    expect([again.questions, again.numbers, again.belt_tiles]).toEqual([read.questions, read.numbers, read.belt_tiles]);
}

const linesOf = ({ belt_tiles }: LayoutBuildRead): Map<number, number[]> => {
    const lines = new Map<number, number[]>();
    for (const { entity_number, line } of belt_tiles) lines.set(line, [...lines.get(line) ?? [], entity_number]);
    return lines;
};

function expectSameNumbers(before: LayoutBuildRead, after: LayoutBuildRead): void {
    for (const list of ["machines", "drills", "inserters", "chests"] as const) {
        const kept = Object.entries(before.numbers[list]).filter(([entity]) => Number(entity) in after.numbers[list]);
        expect(kept.map(([entity]) => [entity, after.numbers[list][Number(entity)]])).toEqual(kept);
    }
    const lines = linesOf(after);
    for (const [first, line] of linesOf(before)) {
        if (lines.get(first)?.join() === line.join()) expect([first, after.numbers.belts[first]]).toEqual([first, before.numbers.belts[first]]);
    }
}

/** Each field that was stated for a belt is stated for each part of it that is left, or the part has a notice of its lane end */
function expectSameAdditions(before: LayoutBuild, before_read: LayoutBuildRead, { build, belt_notices }: Edited, after_read: LayoutBuildRead, { additions = [], belt, reversed }: Planned): void {
    const present = new Set(entitiesOf(build).map(({ entity_number }) => entity_number));
    for (const table of ["entities", "circuit"] as const) {
        const [was, is] = [before, build].map(one => (table === "entities" ? one.additions?.entities : one.circuit_set) as Record<string, unknown> | undefined ?? {});
        for (const [entity, value] of Object.entries(was)) if (present.has(Number(entity)) && !(table === "entities" && additions.includes(Number(entity)))) expect([entity, is[entity]]).toEqual([entity, value]);
    }
    const line_after = new Map(after_read.belt_tiles.map(({ entity_number, line }) => [entity_number, line]));
    const said = new Set([
        ...statementsOf(build.additions?.belts).map(({ at, lane, field }) => `${line_after.get(at)}:${lane}:${field}`),
        ...belt_notices.map(({ entity_number, lane, field }) => `${line_after.get(entity_number)}:${lane}:${field}`),
    ]);
    const before_statements = statementsOf(before.additions?.belts);
    for (const line of linesOf(before_read).values()) {
        if (belt !== undefined && line.includes(belt)) continue;
        const swapped = reversed !== undefined && line.includes(reversed);
        for (const { at, lane, field } of before_statements) {
            if (!line.includes(at)) continue;
            for (const piece of line) if (present.has(piece)) expect(said).toContain(`${line_after.get(piece)}:${swapped && lane !== 0 ? 3 - lane : lane}:${field}`);
        }
    }
}

describe("a sample that is edited", () => {
    it.each(samples)("%s reads as a paste of what the edits left, with the numbers and additions that it had", file => {
        const text = fs.readFileSync(path.join(SAMPLES, file), "utf8").trim();
        const { build: imported, inputs } = settle(text);
        const start = deepFreeze(saved(text, inputs, imported));
        const start_read = readStored(start);
        const roll = rollsOf(1 + samples.indexOf(file));
        const kinds = Object.keys(KINDS);

        /** The build after an edit and its read, undefined for a refusal */
        const edited = (build: LayoutBuild, read: LayoutBuildRead, kind: string): { build: LayoutBuild; read: LayoutBuildRead } | undefined => {
            const planned = KINDS[kind](entitiesOf(build), roll);
            const outcome = planned?.edit(build, EDIT_DATA);
            if (planned === undefined || outcome === undefined || outcome.kind === "refused") return undefined;
            taken_kinds.add(kind);
            deepFreeze(outcome.build);
            if (entitiesOf(outcome.build).length === 0) return undefined;
            const after = readStored(outcome.build);
            expectAsPasted(outcome.build, after);
            expectOneNumber(after);
            expectSameNumbers(read, after);
            expectSameAdditions(build, read, outcome, after, planned);
            // the page stores the numbers of each read
            return { build: deepFreeze({ ...outcome.build, numbers: after.numbers }), read: after };
        };

        const size = entitiesOf(start).length;
        for (let single = 0; single < Math.max(1, Math.min(10, Math.floor(500 / size))); single++) edited(start, start_read, kinds[(samples.indexOf(file) * 5 + single) % kinds.length]);

        // three edits as one step: the reader refuses a build with anything in it that only the step needs
        const some = [0, 1, 2].map((): LayoutEdit => (build, data) => {
            const entities = entitiesOf(build);
            const outcome = entities.length === 0 ? undefined : KINDS[kinds[roll(kinds.length)]](entities, roll)?.edit(build, data);
            return outcome === undefined || outcome.kind === "refused" ? { kind: "edited", build, placed: [], belt_notices: [] } : outcome;
        });
        const step = editInOneStep(some)(start, EDIT_DATA);
        if (step.kind === "edited" && entitiesOf(step.build).length > 0) {
            const after = readStored(step.build);
            expectAsPasted(step.build, after);
            expectOneNumber(after);
            // a new entity can get the entity number of a removed one, and then it is another entity
            if (!step.placed.some(number => entitiesOf(start).some(({ entity_number }) => entity_number === number))) expectSameNumbers(start_read, after);
        }

        let state = { build: start, read: start_read };
        for (let step = 0; step < 6; step++) state = edited(state.build, state.read, kinds[roll(kinds.length)]) ?? state;
    });

    it("takes an edit of every kind, so that none is only refused", () => {
        expect([...taken_kinds].sort()).toEqual(Object.keys(KINDS).sort());
    });
});
