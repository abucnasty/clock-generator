import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

it("keeps re-exports at feature entries, including aliases and type-only imports", () => {
    const dir = mkdtempSync(join(tmpdir(), "feature-exports-"));
    try {
        mkdirSync(join(dir, "src/features/search"), { recursive: true });
        writeFileSync(join(dir, "tsconfig.json"), "{}");
        writeFileSync(join(dir, "src/features/search/index.ts"), 'export * from "../../model";');
        writeFileSync(join(dir, "src/model.ts"), 'const x = 1; export { x };');
        writeFileSync(join(dir, "src/view.tsx"), [
            'export * from "./model";',
            'export type { Value as Choice };',
            'import type { x as Value } from "./model";',
            'import * as model from "./model"; export default (model);',
        ].join("\n"));
        const run = spawnSync(process.execPath, [resolve("scripts/engine-boundaries.js"), join(dir, "tsconfig.json")], { encoding: "utf8" });
        expect(run.status).toBe(1);
        expect(run.stderr.match(/\w+\.tsx?:\d+ Re-export/g)).toEqual(["view.tsx:1 Re-export", "view.tsx:2 Re-export", "view.tsx:4 Re-export"]);
    } finally {
        rmSync(dir, { recursive: true });
    }
});
