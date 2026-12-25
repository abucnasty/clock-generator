import { describe, expect, it } from "vitest";
import type { BlueprintWire } from "../../blueprints/components";
import { CircuitReplay } from "./circuit-replay";

const signal = (name: string) => ({ name: `signal-${name}` });
const constantOutput = (name: string) => ({ signal: signal(name), copy_count_from_input: false, constant: 1 });

/** Puts out A = 1 on both colours */
const source = { entity_number: 1, name: "constant-combinator",
    control_behavior: { sections: { sections: [{ filters: [{ ...signal("A"), count: 1 }] }] } } };

function decider(entity_number: number, decider_conditions: object) {
    return { entity_number, name: "decider-combinator", control_behavior: { decider_conditions } };
}

/** Copies A while it is there */
const copier = (entity_number: number) => decider(entity_number, {
    conditions: [{ first_signal: signal("A"), comparator: ">", constant: 0 }],
    outputs: [{ signal: signal("A"), copy_count_from_input: true }],
});

function replayOf(entities: object[], wires: BlueprintWire[], ticks = 2): CircuitReplay {
    const replay = new CircuitReplay({ entities: entities as never, wires });
    for (let tick = 0; tick < ticks; tick++) replay.step();
    return replay;
}

describe("the wires of a replayed blueprint", () => {
    const chain = [source, copier(2), copier(3)];

    it.each<[string, BlueprintWire]>([
        ["red", [2, 3, 3, 1]],
        ["green", [2, 4, 3, 2]],
    ])("carry a signal from a %s output to an input of the same colour", (_, wire) => {
        expect([...replayOf(chain, [[1, 1, 2, 1], wire]).output(3)]).toEqual([["signal-A", 1]]);
    });

    it.each<[string, BlueprintWire]>([
        ["red", [1, 1, 2, 1]],
        ["green", [1, 2, 2, 2]],
    ])("carry a signal between two %s inputs", (_, wire) => {
        expect([...replayOf(chain, [wire]).output(2)]).toEqual([["signal-A", 1]]);
    });

    it.each<[string, BlueprintWire, RegExp]>([
        ["a green output and a red input", [2, 4, 3, 1], /green connector 4 of decider-combinator 2 .*red connector 1 of decider-combinator 3/],
        ["a red output and a green input", [2, 3, 3, 2], /red connector 3 of decider-combinator 2 .*green connector 2 of decider-combinator 3/],
        ["two inputs of different colours", [1, 1, 2, 2], /red connector 1 of constant-combinator 1 .*green connector 2 of decider-combinator 2/],
    ])("are refused between %s", (_, wire, message) => {
        expect(() => replayOf(chain, [wire])).toThrow(message);
    });

    it("may be power wires, whose connectors have no colour", () => {
        const pole = { entity_number: 3, name: "small-electric-pole" };
        const power_switch = { entity_number: 4, name: "power-switch" };
        const replay = replayOf([source, copier(2), pole, power_switch], [[1, 1, 2, 1], [3, 5, 4, 6]]);
        expect([...replay.output(2)]).toEqual([["signal-A", 1]]);
    });
});

describe("a decider without conditions", () => {
    const outputs = [constantOutput("B")];

    it("gives its else outputs", () => {
        const empty = decider(2, { conditions: [], outputs, else_outputs: [constantOutput("C")] });
        expect([...replayOf([source, empty], [[1, 1, 2, 1]]).output(2)]).toEqual([["signal-C", 1]]);
    });

    it("gives nothing when it has no else outputs", () => {
        const empty = decider(2, { conditions: [], outputs });
        expect([...replayOf([source, empty], [[1, 1, 2, 1]]).output(2)]).toEqual([]);
    });
});
