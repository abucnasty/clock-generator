import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const script = resolve("scripts/item-ref-guard.js");
const fixtures = resolve("tests/scripts/fixtures/item-ref-guard");
const check = (tsconfig: string) => spawnSync(process.execPath, [script, resolve(fixtures, tsconfig)], { encoding: "utf8" });

describe("item-ref guard", () => {
    it("reports the unsafe uses and accepts value-based operations", () => {
        const expected = readFileSync(resolve(fixtures, "cases.ts"), "utf8").split("\n").flatMap((line, index) => {
            const rule = line.match(/\/\/ unsafe: (\w+)$/)?.[1];
            return rule ? [`${index + 1} ${rule}`] : [];
        });
        const { status, stdout, stderr } = check("item-ref.json");
        expect(status).toBe(1);
        const found = [...(stdout + stderr).matchAll(/cases\.ts:(\d+):\d+ (\w+)/g)].map(([, line, rule]) => `${line} ${rule}`);
        expect(found).toEqual(expected);
    });

    it("fails if the program has no ItemRef declaration", () => {
        const { status, stdout, stderr } = check("no-item-ref.json");
        expect(status).toBe(1);
        expect(stdout + stderr).toBe("item-ref guard: no ItemRef declaration\n");
    });

    it("stops on settings that TypeScript cannot read whole, such as a missing base file", () => {
        const { status, stderr } = check("missing-base.json");
        expect(status).toBe(1);
        expect(stderr).toContain("no-such-file.json");
        expect(stderr).not.toContain("no ItemRef declaration");
    });
});
