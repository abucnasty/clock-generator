import { describe, expect, it } from "vitest";
import { ConfigSchema } from "./schema";
import { Config } from "./index";
import { lanesExactlyFullInsights, outputLinesInsights, sideLoadedDropInsights } from "../crafting/explain/insights";
import { generateClockAlternatives } from "../crafting/alternatives/alternatives";
import { describeSideLoadedDrop, sideLoadedDropNote, sideLoadedDrops, sideLoadedDropWarning } from "./side-loaded-drop";

/** A gear assembler filled from a chest by inserter 1 and emptied onto a belt by inserter 2, which may be marked */
const gears = (mark?: object): Config => ConfigSchema.parse({
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
    inserters: [
        { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } },
        { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1, ...(mark && { drop_capture: mark }) } },
    ],
    belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 4 }] }],
    chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] }],
});
const MARK = { status: "side-loaded", tiles: 3 };
const warnings = () => {
    const warned: string[] = [];
    return { warned, logger: { log() { }, warn: (message: string) => { warned.push(message); }, error() { }, debug() { } } };
};

describe("a drop marked as side-loading onto a belt downstream", () => {
    it("is read from the sink, and a config without the mark has none", () => {
        expect(sideLoadedDrops(gears(MARK))).toEqual([{ inserter_id: 2, tiles: 3 }]);
        expect(sideLoadedDrops(gears())).toEqual([]);
        expect(sideLoadedDropWarning(gears())).toBeNull();
        expect(sideLoadedDropNote([])).toBeNull();
    });

    it("is kept by the schema as it was exported", () => {
        expect(gears(MARK).inserters[1].sink).toEqual({ type: "belt", id: 1, drop_capture: MARK });
        expect(gears({ status: "side-loaded", tiles: 1 }).inserters[1].sink).toMatchObject({ drop_capture: { tiles: 1 } });
    });

    it.each([
        [{ status: "side-loaded", tiles: 0 }],
        [{ status: "side-loaded", tiles: 1.5 }],
        [{ status: "side-loaded" }],
        [{ status: "merged", tiles: 3 }],
    ])("is refused by the schema when it is malformed: %j", mark => {
        expect(() => gears(mark)).toThrow();
    });

    it("is told in the approved wording: a sentence for each inserter, then the advice", () => {
        expect(describeSideLoadedDrop({ inserter_id: 15, tiles: 3 })).toBe("Inserter 15 drops onto a 3 tile belt buffer that side-loads onto another belt.");
        expect(sideLoadedDropNote([{ inserter_id: 15, tiles: 3 }, { inserter_id: 16, tiles: 3 }])).toBe(
            "Inserter 15 drops onto a 3 tile belt buffer that side-loads onto another belt. "
            + "Inserter 16 drops onto a 3 tile belt buffer that side-loads onto another belt. "
            + "The clock may make less in the game than shown here, most of all when these inserters are switched on at the same time as "
            + "others that drop onto the belt. Give each of these drops a belt of its own, or check the clock in the game.");
    });

    it("is generated, with a build insight on every clock and one warning in the log, and changes no clock", () => {
        const plain = generateClockAlternatives(gears(), { logger: warnings().logger });
        const { warned, logger } = warnings();
        const marked = generateClockAlternatives(gears(MARK), { logger });
        expect(marked.alternatives.length).toBeGreaterThan(0);
        for (const alternative of marked.alternatives) {
            expect(alternative.insights.filter(it => it.id === "side-loaded-drop")).toEqual([{
                id: "side-loaded-drop",
                scope: "build",
                title: "Known limit: a drop onto a belt that side-loads onto another",
                what: "The inserter that drops iron gear wheel drops onto a 3 tile belt buffer that side-loads onto another belt.",
                why: "",
                explanation: "The clock may make less in the game than shown here, most of all when these inserters are switched on at the same time as "
                    + "others that drop onto the belt. Give each of these drops a belt of its own, or check the clock in the game.",
            }]);
        }
        expect(warned).toEqual([sideLoadedDropWarning(gears(MARK))]);
        // everything else about every clock is what it is without the mark
        const withoutInsight = (result: typeof marked) => JSON.stringify(result.alternatives.map(alternative =>
            ({ ...alternative, insights: alternative.insights.filter(it => it.id !== "side-loaded-drop") })));
        expect(withoutInsight(marked)).toBe(withoutInsight(plain));
    });

    it("is not told about a build without the mark", () => {
        const { warned, logger } = warnings();
        const { alternatives } = generateClockAlternatives(gears(), { logger });
        expect(alternatives.flatMap(it => it.insights).filter(it => it.id === "side-loaded-drop")).toEqual([]);
        expect(warned).toEqual([]);
    });
});

describe("advisories when output lines are stated", () => {
    const config = (output_lines?: Config["output_lines"]): Config => {
        const marked = gears(MARK);
        return { ...marked, output_lines, setpoint: { ...marked.setpoint, items_per_second: 240 } };
    };
    const fallbacks = { fallbacks: [{ inserter: 2, copy: 1, entity: null, rule: "drop-no-rule" as const,
        reason: "The marked drop carries iron plate. The target is iron gear wheel." }] };

    it("keeps both legacy advisories on a marked build with an exactly full belt", () => {
        const without = config();
        expect(sideLoadedDropInsights(without)).toHaveLength(1);
        expect(lanesExactlyFullInsights(without)).toHaveLength(1);
    });

    it("gives the imported fallback an actionable insight after generation", () => {
        const build = { ...gears(MARK), output_lines: fallbacks };
        const { warned, logger } = warnings();
        const { alternatives } = generateClockAlternatives(build, { logger });
        expect(sideLoadedDrops(build)).toEqual([]);
        expect(alternatives.length).toBeGreaterThan(0);
        for (const alternative of alternatives) {
            expect(alternative.insights.find(it => it.id === "side-loaded-drop")).toBeUndefined();
            expect(alternative.insights).toContainEqual(expect.objectContaining({
                id: "output-line-fallback-other-item", title: "These drops carry a different item",
                what: expect.stringContaining("Inserter 2."),
            }));
        }
        expect(warned).not.toContain(sideLoadedDropWarning(gears(MARK)));
    });

    it("warns once per marked inserter with an unmapped drop", () => {
        const unmapped = (inserter: number, copy: number) =>
            ({ inserter, copy, entity: null, rule: "graph-refused" as const, cause: "unmapped-drop" as const, reason: "" });
        const build = gears(MARK);
        build.setpoint.copies = 3;
        build.output_lines = {
            copies: 3,
            lines: [{ id: "outlet", length: 256, end: "loader" }],
            side_loads: [],
            splitters: [],
            drops: [{ inserter: 2, copy: 2, entity: null, line: "outlet", spot: 128 }],
            terminal_lanes: [{ line: "outlet", belt: 1, lane: 1, physical: 1 }],
            fallbacks: [unmapped(2, 3), unmapped(1, 1), unmapped(2, 1)],
        };
        expect(sideLoadedDrops(build)).toEqual([{ inserter_id: 2, tiles: 3, unmapped_copies: [1, 3] }]);
        expect(sideLoadedDropWarning(build)).toContain("Side loads not simulated.");
        expect(sideLoadedDropInsights(build)).toEqual([expect.objectContaining({
            mark: "caution", title: "Side loads not simulated", inserters: [2],
            what: expect.stringContaining("(copies 1, 3)"), explanation: "Check the clock in Factorio.",
        })]);
    });

    it("keeps actionable refusals and missed swings and omits waits alone", () => {
        const reason = "Inserter 2 of copy 1 has a local drop position.";
        const run = { statuses: [{ inserter: 2, copy: 1, status: "fallback" as const, rule: "runtime-refused", reason }], window: [10, 90] as [number, number],
            deliveries: [], waits: [{ inserter: 3, copy: 2, line: "buffer", start: 16, recovery: "open" as const,
                join: { kind: "side_load" as const, sender: "buffer", receiver: "main" } }],
            misses: [{ inserter: 4, copy: 1, join: null, tick: 22 }, { inserter: 4, copy: 2, join: null, tick: 22 }] };
        const insights = outputLinesInsights(config(fallbacks), run, true);
        expect(insights).toEqual([
            expect.objectContaining({
                id: "output-line-fallback-runtime-position", scope: "clock", what: expect.stringContaining("Inserter 2."), inserters: [2],
            }),
            expect.objectContaining({ title: "Output belts block swings", inserters: [4],
                what: "These inserters missed swings because a join on the output belt was full.",
                explanation: "Give the affected inserters separate output lanes or belts." }),
        ]);
        expect(outputLinesInsights(config(fallbacks), { ...run, misses: null }, true)).toEqual(insights.slice(0, 1));
    });

    it("groups actionable fallbacks by cause and skips generic saved and newly written fallbacks", () => {
        const fallback = (inserter: number, copy: number, reason: string, cause?: "copies-mismatch" | "unmapped-drop") =>
            ({ inserter, copy, entity: null, rule: "graph-refused" as const, reason, cause });
        const build = config({ fallbacks: [
            fallback(8, 1, "The applied output lines do not name this drop."),
            fallback(9, 1, "no public text needed", "unmapped-drop"),
            fallback(5, 1, "Internal diagnostic", "copies-mismatch"),
            fallback(2, 2, "The output lines hold 1 copy as the blueprint does, and the setpoint asks for 2 (rule graph-refused)."),
            ...fallbacks.fallbacks,
        ] });
        expect(outputLinesInsights(build, undefined, false)).toEqual([
            expect.objectContaining({ id: "output-line-fallback-other-item", what: expect.stringMatching(/^Inserter 2\./) }),
            expect.objectContaining({ id: "output-line-fallback-copies-mismatch", what: expect.stringMatching(/^Inserter 2 \(copy 2\) and Inserter 5\./),
                explanation: expect.stringContaining("Match the setpoint's copy count") }),
        ]);
    });

    it("omits wait and reused-run notes for an untried listing and leaves its exactly-full advisory", () => {
        const build = config(fallbacks);
        expect(outputLinesInsights(build, undefined, false).map(it => it.id)).toEqual(["output-line-fallback-other-item"]);
        expect(lanesExactlyFullInsights(build)).toHaveLength(1);
    });
});
