import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { config_paths } from "./config-paths";
import { OutputBeltSchema, outputBeltGeometry, outputBeltProblems } from "./output-belt";

const sample = JSON.parse(readFileSync(config_paths.MILITARY_SCIENCE_240, "utf8"));
const belt = OutputBeltSchema.parse(sample.output_belt);
const geometry = outputBeltGeometry(belt, 9);

describe("the military science sample", () => {
    describe("its output belt", () => {
        // Two mirrored lines. Each side belt turns twice and side-loads an entrance on its own line.
        it("has the five copies' side loads 9 tiles apart on each line, each on an entrance, and the loader 10 tiles after the fifth", () => {
            expect(geometry.side_loads).toHaveLength(10);
            expect(geometry.groups.map(group => [group.stretches, group.infinite_end_stretch])).toEqual([[[1], 1], [[2], 2]]);
            for (const [stretch, numbers, lane] of [[1, [1, 3, 5, 7, 9], "left"], [2, [2, 4, 6, 8, 10], "right"]] as const) {
                const loads = geometry.side_loads.filter(load => load.stretch === stretch);
                expect(loads.map(load => [("side_belt_of_copy" in load.sender) ? load.sender.side_belt_of_copy : 0, load.tile, load.layout, load.lane]))
                    .toEqual(numbers.map((number, copy) => [number, copy * 9, "side-entrance", lane]));
                expect(geometry.infinite_ends.find(end => end.stretch === stretch)!.tile).toBe(4 * 9 + 10);
            }
        });

        it("drops each output inserter on the lane of its side belt that the entrance's hood passes, and on no other", () => {
            expect(geometry.side_belts).toHaveLength(10);
            for (const number of [1, 3, 5, 7, 9]) expect(geometry.side_belts.find(belt => belt.number === number)!.lane).toBe("right");
            for (const number of [2, 4, 6, 8, 10]) expect(geometry.side_belts.find(belt => belt.number === number)!.lane).toBe("left");
            for (const belt of geometry.side_belts) expect(belt.line_end.left).toBe(belt.line_end.right);
            // the other lane would stop at the hood, and the section is refused
            const swapped = { ...belt, side_belts: belt.side_belts!.map(entry => ({ ...entry, lane: entry.lane === "left" ? "right" as const : "left" as const })) };
            const problems = outputBeltProblems(swapped, sample.setpoint.copy_offset, 2);
            expect(problems.length).toBeGreaterThan(0);
            expect(problems[0].message).toMatch(/hood shuts that lane/);
            const tenth = { ...belt, side_belts: belt.side_belts!.flatMap(row => row.outputs.includes(10)
                ? [{ ...row, outputs: row.outputs.filter(n => n !== 10) }, { ...row, outputs: [10], lane: "right" as const }] : [row]) };
            expect(outputBeltProblems(tenth, sample.setpoint.copy_offset, 2)).toMatchObject([
                { path: ["stretches", 1, "points", 4], message: expect.stringMatching(/hood shuts that lane/) },
            ]);
        });
    });
});
