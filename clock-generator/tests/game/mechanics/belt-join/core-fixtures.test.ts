import fs from "fs";
import path from "path";
import { expect, test } from "vitest";
import { COPIES } from "./cases";
import { CORE_FIXTURES_DIR, coreFixtureText } from "./core-fixtures";
import { compressed, decompressed, loadKept } from "./recording";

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
const kept = COPIES.filter(copy => copy.kept);
const write = process.env.JOIN_CORE_FIXTURES_WRITE === "1";

test("every kept copy has its core fixture and no other copy has one", () => {
    const names = kept.map(copy => `${copy.name}.json.zst`).sort();
    if (write) {
        fs.mkdirSync(CORE_FIXTURES_DIR, { recursive: true });
        for (const file of fs.readdirSync(CORE_FIXTURES_DIR)) if (!names.includes(file)) fs.rmSync(path.join(CORE_FIXTURES_DIR, file));
    }
    expect(names).toHaveLength(34);
    if (!write) expect(fs.readdirSync(CORE_FIXTURES_DIR).sort()).toEqual(names);
});

test.each(kept.map(copy => copy.name))("%s: its core fixture is what core-fixtures.ts writes", name => {
    const text = coreFixtureText(COPIES.find(copy => copy.name === name)!, loadKept(name));
    const file = path.join(CORE_FIXTURES_DIR, `${name}.json.zst`);
    if (write && !(fs.existsSync(file) && decompressed(file) === text)) fs.writeFileSync(file, compressed(text));
    expect(decompressed(file) === text, `${name}: run this file with JOIN_CORE_FIXTURES_WRITE=1`).toBe(true);
});
