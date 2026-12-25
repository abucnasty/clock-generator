import fs from "fs";
import os from "os";
import path from "path";
import { describe, expect, test } from "vitest";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { writeCommitted } from "../../committed-data.cjs";
import { keyText, readKindTraces, type KindTrace } from "./belt-pickup-kinds";
import { knownMismatchOf, REPORT_HEADER, reportRow, verdict } from "./belt-pickup-kinds-of-belt";

/**
 * Belt-pickup recordings from any folder against the core, before they are committed: every `.json.zst` in the folder and
 * the folders in it, as cut-fixture.py writes them. The place and the key need no entry anywhere. It fails when a recording
 * differs from the simulator, except a known mismatch of the legendary stack inserter.
 *
 * BELT_PICKUP_RECORDINGS=<folder> names the folder. BELT_PICKUP_FOLDER_REPORT=<file> writes a line for each recording.
 */

interface FolderReplay { traces: KindTrace[]; differing: string[] }

function replayFolder(folder: string): FolderReplay {
    const files = fs.readdirSync(folder, { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".json.zst")).sort();
    const traces = files.flatMap(name => readKindTraces(path.join(folder, name)));
    const differing = traces.filter(trace => knownMismatchOf(trace) === undefined).map(trace => [trace, verdict(trace)] as const)
        .filter(([, said]) => said !== "match").map(([trace, said]) => `${trace.id} (${keyText(trace.key)}): ${said}`);
    return { traces, differing };
}

describe("the replay of a folder", () => {
    test("reads the folders in it, and names a recording that differs", () => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), "belt-pickups-"));
        try {
            const [first, second] = readKindTraces(path.join(game_fixture_paths.KINDS, "window", "turbo-s4-backed-lboth-w400-f1-win2of6.json.zst"));
            const held = [...second.held];
            held[4]++;
            fs.mkdirSync(path.join(folder, "new-place"));
            writeCommitted(path.join(folder, "new-place", "game.json.zst"), JSON.stringify({ traces: [{ ...first, id: "new-place/game/0" }, { ...second, id: "new-place/game/1", held }] }));
            const { traces, differing } = replayFolder(folder);
            expect(traces.map(trace => trace.id)).toEqual(["new-place/game/0", "new-place/game/1"]);
            expect(differing).toEqual([expect.stringMatching(/^new-place\/game\/1 .*: sample 4: held count: /)]);
        } finally {
            fs.rmSync(folder, { recursive: true });
        }
    });
});

const asked = process.env.BELT_PICKUP_RECORDINGS;
describe.runIf(asked)("the folder that BELT_PICKUP_RECORDINGS names", () => {
    test("every recording matches the simulator", () => {
        const { traces, differing } = replayFolder(asked!);
        const report = process.env.BELT_PICKUP_FOLDER_REPORT;
        if (report) fs.writeFileSync(report, [REPORT_HEADER, ...traces.map(reportRow)].join("\n") + "\n");
        expect(traces.length, `the recordings in ${asked}`).toBeGreaterThan(0);
        expect(differing, `${differing.length} of ${traces.length} recordings differ from the game`).toEqual([]);
    }, 3_600_000);
});
