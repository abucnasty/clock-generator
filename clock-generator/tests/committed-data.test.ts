import fs from "fs";
import os from "os";
import path from "path";
import url from "url";
import zlib from "zlib";
import { describe, expect, it } from "vitest";
import { compressed, decompressed, decompressedBytes, readCommittedJson, writeCommitted } from "./committed-data.cjs";
import { loadFullRecording } from "./game/mechanics/belt-drop-timing/recording";

function inTempFolder(test: (directory: string) => void) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "committed-data-"));
    try {
        test(directory);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
}

describe("committed data", () => {
    it("reads back what it writes", () => inTempFolder(directory => {
        const file = path.join(directory, "data.json.zst");
        const text = JSON.stringify({ ticks: [1, 2, 3], name: "iron gear" }, null, 2) + "\n";
        writeCommitted(file, text);
        expect(decompressed(file)).toBe(text);
        expect(readCommittedJson<{ ticks: number[] }>(file).ticks).toEqual([1, 2, 3]);
        expect(Buffer.from(decompressedBytes(file)).equals(Buffer.from(text, "utf8"))).toBe(true);
        expect(decompressed(url.pathToFileURL(file))).toBe(text);
    }));

    it("refuses a path that does not end in .zst", () => inTempFolder(directory => {
        for (const name of ["data.json", "data.json.gz"]) {
            const file = path.join(directory, name);
            fs.writeFileSync(file, "{}");
            expect(() => decompressed(file)).toThrow(name);
            expect(() => readCommittedJson(file)).toThrow(name);
            expect(() => decompressedBytes(file)).toThrow(name);
            expect(() => writeCommitted(file, "{}")).toThrow(name);
        }
    }));

    it("compresses a text of a few MB as one frame that decodes whole", () => {
        const chunk = JSON.stringify(Array.from({ length: 5_000 }, (_, tick) => [tick, tick % 7, (tick * 31) % 256, [[tick % 3, tick, 64]]]));
        const text = `{"rows":[${Array.from({ length: 40 }, () => chunk).join(",")}]}`;
        expect(text.length).toBeGreaterThan(4_000_000);
        const bytes = compressed(text);
        expect(bytes.length).toBeLessThan(text.length);
        expect(zlib.zstdDecompressSync(bytes).toString("utf8")).toBe(text);
    });
});

describe("loadFullRecording of a zstd capture", () => {
    it("reads a .json.zst full recording", () => {
        const recording = {
            info: { scenarios: [], status: {}, force: { inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0 },
                research_unchanged: true, factorio: "2.1.24", go: 0, ticks: 2, slots: 1 },
            columns: ["tick", "held", "status", "stacks"],
            runs: { only: [[0, 0, 0, {}], [1, 1, 0, [[0, 1, 64, 3]]]] },
        };
        inTempFolder(directory => {
            const file = path.join(directory, "x.json.zst");
            fs.writeFileSync(file, zlib.zstdCompressSync(JSON.stringify(recording)));
            const loaded = loadFullRecording(file);
            expect(loaded.runs.only[0][3]).toEqual([]);
            expect(loaded.runs.only[1]).toEqual([1, 1, 0, [[0, 1, 64, 3]]]);
            expect(loaded.info.factorio).toBe("2.1.24");
        });
    });
});
