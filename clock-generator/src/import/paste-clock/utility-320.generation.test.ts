import * as fs from "fs";
import * as path from "path";
import { describe, expect, it } from "vitest";
import { pastedConfigOf } from "../../../tests/paste-suites";

const SAVED = path.join(__dirname, "..", "..", "crafting", "graph", "fixtures", "utility-320-paste.json");

type Saved = { machines: { direction?: number; mirror?: boolean }[]; chests: { id: number }[]; inserters: { source: { type: string; id: number }; sink: { type: string; id: number } }[];
    output_lines?: { fallbacks: { cause: string }[] } };

/** What a clock is made of: not the way a machine faces, nor a chest that no inserter uses, nor output lines (asserted apart) */
function clocked({ machines, chests, output_lines: _output_lines, ...config }: Saved) {
    const used = new Set(config.inserters.flatMap(({ source, sink }) => [source, sink]).filter(end => end.type === "chest").map(end => end.id));
    return { ...config, machines: machines.map(({ direction: _direction, mirror: _mirror, ...machine }) => machine), chests: chests.filter(chest => used.has(chest.id)) };
}

// The paste's two groups of machines drop onto the same two output lanes. The groups of this saved configuration, and the cut of one, are
// tested in src/crafting/graph/regions.test.ts and src/crafting/alternatives/region-layer.test.ts, and one group's clock on every group, with its
// tightening, on a small build in src/crafting/alternatives/region-layer.generation.test.ts: here the paste gives the saved configuration.
// The coal belt runs from the feeders at x 217.5 to its first taker on the entrance at x 236.5, whose tile is entrance 0: 18 tiles, a left bend
// and a right bend (401/256 tiles together). The belt of robot frames and processing units has 18 tiles and one right bend (295/256 tiles on
// lane 1, 106/256 on lane 2) before its first taker, and no entrances, since it turns between its takers.
describe("a pasted blueprint of the utility science 320 sample", () => {
    it("gives the saved configuration, with every question answered by the file", () => {
        const { settled, config } = pastedConfigOf("utility-320", 1);
        expect(settled.unanswered).toEqual([]);
        const pasted = JSON.parse(JSON.stringify(config)) as Saved;
        const saved = JSON.parse(fs.readFileSync(SAVED, "utf8")) as Saved;
        expect(clocked(pasted)).toEqual(clocked(saved));
        expect(clocked(pasted).chests).toHaveLength(8);
        // the blueprint holds one copy and the setpoint asks for three: no output line runs, so every output is a drop on its own tile
        expect(pasted.output_lines).toEqual({ fallbacks: pasted.output_lines!.fallbacks });
        expect(new Set(pasted.output_lines!.fallbacks.map(({ cause }) => cause))).toEqual(new Set(["copies-mismatch"]));
    });
});
