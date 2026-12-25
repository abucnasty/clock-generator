import fs from "fs";
import path from "path";
import { expect, test } from "vitest";
import { COPIES } from "./cases";
import { CORE_FIXTURES_DIR, coreFixtureText } from "./core-fixtures";
import { PROMOTED_PCK_COPIES } from "./pck-cases";
import { compressed, decompressed, KeptCopy, loadKept } from "./recording";

/**
 * The Rust core's fixtures of the kept copies (core-fixtures.ts) are what the recordings and `layoutOf` give. Write them
 * again after a change to either, and only this way:
 *
 *   JOIN_CORE_FIXTURES_WRITE=1 npx vitest run --project unit tests/game/mechanics/belt-join/core-fixtures.test.ts
 *
 * which writes every file in core-fixtures/ whose text changed or that is missing, and removes the files of copies no
 * longer kept. The files are zstd-compressed (`<name>.json.zst`); the check compares their decompressed text, so another
 * zstd's bytes do not fail it.
 */
/** Kept copies that only the TypeScript model replays */
const WITHOUT_FIXTURE = ["entrance-line-at-point", "entrance-line-behind-point", "entrance-behind-stack-ahead",
    "entrance-landing-109", "entrance-landing-113", "entrance-landing-118", "entrance-landing-123"];
const legacy = COPIES.filter(copy => copy.kept && !WITHOUT_FIXTURE.includes(copy.name));
const kept = [...legacy, ...PROMOTED_PCK_COPIES.filter(copy => copy.tier === "turbo")];
const write = process.env.JOIN_CORE_FIXTURES_WRITE === "1";

test("every kept copy but those of WITHOUT_FIXTURE has its core fixture and no other copy has one", () => {
    const names = kept.map(copy => `${copy.name}.json.zst`).sort();
    if (write) {
        fs.mkdirSync(CORE_FIXTURES_DIR, { recursive: true });
        for (const file of fs.readdirSync(CORE_FIXTURES_DIR)) if (!names.includes(file)) fs.rmSync(path.join(CORE_FIXTURES_DIR, file));
    }
    expect(legacy).toHaveLength(34);
    if (!write) expect(fs.readdirSync(CORE_FIXTURES_DIR).sort()).toEqual(names);
});

test.each(kept)("$name: its core fixture is what core-fixtures.ts writes", copy => {
    const text = coreFixtureText(copy, loadKept(copy.name));
    const file = path.join(CORE_FIXTURES_DIR, `${copy.name}.json.zst`);
    if (write && !(fs.existsSync(file) && decompressed(file) === text)) fs.writeFileSync(file, compressed(text));
    expect(decompressed(file) === text, `${copy.name}: run this file with JOIN_CORE_FIXTURES_WRITE=1`).toBe(true);
});

test("a curved lone-exit fixture includes the measured rows and the output_lines graph", () => {
    const copy = PROMOTED_PCK_COPIES.find(c => c.name === "pck-lone-exit-curved")!;
    const kept: KeptCopy = {
        name: copy.name, factorio: "2.1.24", belt_stack_size: 4, belt_tier: "turbo",
        drop_lines: ["4,3/1"], lines: [["4,3/1", 256]], put_ons: [[1, "4,3/1", 96, 1]], ends: [],
        rows: [[], [[0, 96]]],
    };
    const f = JSON.parse(coreFixtureText(copy, kept));
    expect(f.rows).toEqual([[], [f.lines.findIndex((l: { id: string }) => l.id === "4,3/1"), 96]]);
    expect(f.drop_lines).toEqual(["4,3/1"]);
    expect(f.output_lines.side_loads).toContainEqual({
        sender: "5,3/1", receiver: "5,4/1", side: "downstream", onto: "underground-exit",
    });
    expect(f.output_lines.drops).toEqual([{ inserter: 1, copy: 1, line: "4,3/1", spot: 128 }]);
});
