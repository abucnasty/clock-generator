// Edits of every sample build: what is left reads as a fresh paste of it does, and no number or addition that a user saw changes.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { FORMATS, type Edited, type LayoutEdit } from "../../../tests/import/edited-builds";
import { DATA, encode, expectOneNumber, importOf, inPasteNumbers, RESEARCH, saved, settle, takenOf, withoutLabels, type Raw } from "../../../tests/import/layout-builds";
import type { Statement } from "./belt-statements";
import type { ImportInputs } from "../../import";
import { answersOf, type Addition } from "../../layout-build/answers";
import type { LayoutBuildRead } from "../../layout-build/read";
import type { LayoutBuild } from "../../layout-build/schema";
import { statementsOf } from "../../layout-build/edits/belt-statements";
import { editDataOf } from "../../stored-build/edit-data";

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

describe.each(FORMATS)("on $format,", ({ edits: { copyEntities, drawBelt, editInOneStep, moveEntities, placeEntities, removeBeltLine, removeEntities, setBeltAdditions, setBeltLine, setEntityAdditions, setModules, setValues, turnEntities }, read: readStored }) => {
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

    /** Every entity that stays is called as before, and the table has no number for one that is new */
    function expectSameNumbers(start: LayoutBuild, before: LayoutBuildRead, { build, placed }: Edited, after: LayoutBuildRead): void {
        const new_ones = new Set(placed);
        for (const table of Object.values(build.numbers ?? {})) expect(placed.filter(number => number in table)).toEqual([]);
        for (const list of ["machines", "drills", "inserters", "chests"] as const) {
            const kept = Object.entries(before.numbers[list]).filter(([entity]) => !new_ones.has(Number(entity)) && Number(entity) in after.numbers[list]);
            expect(kept.map(([entity]) => [entity, after.numbers[list][Number(entity)]])).toEqual(kept);
        }
        // a number stays on the pieces that the edit left alone, or else on those that it moved, unless their belt is joined to another one
        const was = new Map(entitiesOf(start).map(entity => [entity.entity_number, entity]));
        const pieces = entitiesOf(build).filter(({ entity_number }) => !new_ones.has(entity_number) && entity_number in before.numbers.belts);
        const isStill = (entity: Entity) => (["position", "direction", "type"] as const).every(key => isDeepStrictEqual(entity[key], was.get(entity.entity_number)![key]));
        const members = new Map<number, Entity[]>();
        for (const piece of pieces) members.set(before.numbers.belts[piece.entity_number], [...members.get(before.numbers.belts[piece.entity_number]) ?? [], piece]);
        const line_after = new Map(after.belt_tiles.map(({ entity_number, line }) => [entity_number, line]));
        const numbers_on = new Map<number, Set<number>>();
        for (const { entity_number } of pieces) numbers_on.set(line_after.get(entity_number)!, (numbers_on.get(line_after.get(entity_number)!) ?? new Set()).add(before.numbers.belts[entity_number]));
        for (const [number, all] of members) {
            const still = all.filter(isStill);
            const staying = still.length > 0 ? still : all;
            if (staying.some(({ entity_number }) => numbers_on.get(line_after.get(entity_number)!)!.size > 1)) continue;
            expect([number, staying.some(({ entity_number }) => after.numbers.belts[entity_number] === number)]).toEqual([number, true]);
        }
        const lines = linesOf(after);
        for (const [first, line] of linesOf(before)) {
            if (!line.some(piece => new_ones.has(piece)) && lines.get(first)?.join() === line.join()) expect([first, after.numbers.belts[first]]).toEqual([first, before.numbers.belts[first]]);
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

    const joined = { asked: 0, agreed: 0 };

    /** What is stated for a belt, one text for each field and value */
    const statedOn = (build: LayoutBuild, pieces: readonly number[]): string[] =>
        [...new Set(statementsOf(build.additions?.belts).filter(({ at }) => pieces.includes(at)).map(({ lane, field, value }) => `${lane}:${field}:${JSON.stringify(value)}`))].sort();

    /** Two belts of a sample with every kind of field stated, and one of them moved or copied, turned or not, to free space and to the end of the other */
    function expectWholeBeltsKeepAll(sample: LayoutBuild, sample_read: LayoutBuildRead, roll: Roll): void {
        const lines = [...linesOf(sample_read).values()];
        const by_number = new Map(entitiesOf(sample).map(entity => [entity.entity_number, entity]));
        const STEP: Readonly<Record<number, [number, number]>> = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };
        const isBelt = (number: number) => typeOf(by_number.get(number)!.name) === "transport-belt";
        const frontOf = ({ position: { x, y }, direction = 0 }: { position: { x: number; y: number }; direction?: number }) => ({ x: x + STEP[direction][0], y: y + STEP[direction][1] });
        const isOn = (one: { x: number; y: number }, other: { x: number; y: number }) => one.x === other.x && one.y === other.y;
        // belts of transport belts only, with the piece that ends each
        const simple = lines.filter(line => line.every(isBelt)).flatMap(line => {
            const ends = line.filter(number => !line.some(other => isOn(by_number.get(other)!.position, frontOf(by_number.get(number)! as never))));
            const starts = line.filter(number => !line.some(other => isOn(by_number.get(number)!.position, frontOf(by_number.get(other)! as never))));
            return ends.length === 1 && starts.length === 1 ? [{ line, end: ends[0], start: starts[0] }] : [];
        });
        if (simple.length < 2) return;
        const [moving, other] = [simple[roll(simple.length)], simple[roll(simple.length)]];
        if (moving === other) return;
        const state = (piece: number, supply_rate: number, flow_direction: 0 | 4 | 8 | 12) => setBeltAdditions(piece, {
            flow_direction, lane_1: { item: IRON, supply_rate, export_rate: 3, stack_size: 2, lane_end: "infinite" }, lane_2: { item: IRON, sharing: "shared", lane_end: "dead_end" },
        });
        const stated = editInOneStep([state(moving.line[roll(moving.line.length)], 5, 4), state(other.line[roll(other.line.length)], 6, 4)])(sample, EDIT_DATA);
        if (stated.kind === "refused") throw new Error(stated.reason);
        const { build } = stated;
        const turnedText = (turns: number) => statedOn(build, moving.line).map(text => text.replace("flow_direction:4", `flow_direction:${(4 + 4 * turns) % 16}`)).sort();
        for (const quarter_turns of [0, 1, 2]) for (const edit of [moveEntities, copyEntities]) {
            const far = { x: 1000, y: 0 };
            const free = edit(moving.line, { by: far, quarter_turns })(build, EDIT_DATA);
            if (free.kind === "refused") throw new Error(free.reason);
            const landed = (outcome: Edited) => (edit === moveEntities ? moving.line : outcome.placed);
            expect(statedOn(free.build, landed(free))).toEqual(turnedText(quarter_turns));
            expect(statedOn(free.build, other.line)).toEqual(statedOn(build, other.line));
            // so that its first piece stands in front of the last one of the other belt
            const first = entitiesOf(free.build).find(({ entity_number }) => entity_number === landed(free)[moving.line.indexOf(moving.start)])!.position;
            const target = frontOf(by_number.get(other.end)! as never);
            const onto = edit(moving.line, { by: { x: far.x + target.x - first.x, y: target.y - first.y }, quarter_turns })(build, EDIT_DATA);
            if (onto.kind === "refused") continue;
            const read = readStored(onto.build);
            const line = linesOf(read).get(read.belt_tiles.find(({ entity_number }) => entity_number === other.end)!.line)!;
            if (!landed(onto).every(piece => line.includes(piece)) || (edit === copyEntities && moving.line.some(piece => line.includes(piece)))) continue;
            // the landed belt can lead on to a third one, which keeps what it states too
            const standing = [...new Set([...other.line, ...line])].filter(piece => !moving.line.includes(piece));
            expect(statedOn(onto.build, line)).toEqual([...new Set([...statedOn(build, standing), ...turnedText(quarter_turns)])].sort());
            const asked = read.questions.flatMap((question): string[] => question.kind === "belt-addition" ? [question.field] : []);
            expect(asked).toEqual(expect.arrayContaining(quarter_turns === 0 ? ["supply_rate"] : ["supply_rate", "flow_direction"]));
            if (quarter_turns === 0) joined.agreed++;
            else joined.asked++;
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
                expectSameNumbers(build, read, outcome, after);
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
                expectSameNumbers(start, start_read, step, after);
            }

            let state = { build: start, read: start_read };
            for (let step = 0; step < 6; step++) state = edited(state.build, state.read, kinds[roll(kinds.length)]) ?? state;
        });

        it.each(samples)("%s keeps all that is stated for a whole belt that is moved or copied, also onto another belt", file => {
            const text = fs.readFileSync(path.join(SAMPLES, file), "utf8").trim();
            const { build, inputs } = settle(text);
            const start = deepFreeze(saved(text, inputs, build));
            const read = readStored(start);
            const roll = rollsOf(77 + samples.indexOf(file));
            for (let pair = 0; pair < 6; pair++) expectWholeBeltsKeepAll(start, read, roll);
        });

        it("has belts that land on the end of another one, turned and not", () => {
            expect(Math.min(joined.asked, joined.agreed)).toBeGreaterThan(5);
        });

        it("takes an edit of every kind, so that none is only refused", () => {
            expect([...taken_kinds].sort()).toEqual(Object.keys(KINDS).sort());
        });
    });
});
