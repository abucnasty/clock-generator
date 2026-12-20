import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

it("keeps re-exports at feature entries, including aliases and type-only imports", () => {
    const dir = mkdtempSync(join(tmpdir(), "feature-exports-"));
    try {
        mkdirSync(join(dir, "src/features/search/deep"), { recursive: true });
        writeFileSync(join(dir, "tsconfig.json"), "{}");
        writeFileSync(join(dir, "src/features/search/index.ts"), 'export * from "../../model";');
        // Only a feature's top index.ts is an entry outside the engine root.
        writeFileSync(join(dir, "src/features/search/deep/index.ts"), 'export * from "../../../model";');
        writeFileSync(join(dir, "src/index.ts"), 'export { x } from "./model";');
        writeFileSync(join(dir, "src/model.ts"), 'const x = 1; export { x };');
        writeFileSync(join(dir, "src/view.tsx"), [
            'export * from "./model";',
            'export type { Value as Choice };',
            'import type { x as Value } from "./model";',
            'import * as model from "./model"; export default (model);',
        ].join("\n"));
        writeFileSync(join(dir, "src/alias.ts"), [
            'import * as model from "./model";',
            'import { x } from "./model";',
            'export const y = (x);',
            'export const { x: z } = model;',
            'export default model.x;',
            'const w = x;',
            'export { w as v };',
            'export const cast = x as unknown as number;',
            'const ns = model; export const viaNamespace = ns.x;',
        ].join("\n"));
        // New values and local definitions stay legal.
        writeFileSync(join(dir, "src/kept.ts"), [
            'import type { x as Value } from "./model";',
            'import { x } from "./model";',
            'export type Alias = Value;',
            'export const fixed = x.toFixed;',
            'let state = x; export { state };',
            'const local = 1; export { local };',
        ].join("\n"));
        writeFileSync(join(dir, "src/json.ts"), [
            'import raw from "./fixture.json";',
            'import text from "./fixture.json?raw";',
            "interface View { ok: boolean }",
            "export const annotated: View = raw;",
            "const typed = raw as unknown as View; export { typed };",
            "export const direct = raw;",
            "export { raw };",
            "export default raw;",
            "export const loose = raw as unknown;",
            "export const satisfied = raw satisfies View;",
            "const first = raw; const second = first; export const alias = second as View;",
            "export const rawText = text as string;",
            "export const inferred = raw as typeof raw;",
            "type Raw = typeof raw; export const hidden = raw as Raw;",
            "export const wrapped = raw as Readonly<typeof raw>;",
            "export const widened = raw as unknown | View;",
            'export const queried = raw as typeof import("./fixture.json");',
            "export const rows = raw as unknown as { ok: boolean }[];",
            "export const lookup = raw as unknown as Record<string, View>;",
        ].join("\n"));
        const run = spawnSync(process.execPath, [resolve("scripts/engine-boundaries.js"), join(dir, "tsconfig.json")], { encoding: "utf8" });
        expect(run.status).toBe(1);
        expect(run.stderr.match(/src\/[\w/]+\.tsx?:\d+ Re-export/g)?.sort()).toEqual([
            "src/alias.ts:3 Re-export",
            "src/alias.ts:4 Re-export",
            "src/alias.ts:5 Re-export",
            "src/alias.ts:7 Re-export",
            "src/alias.ts:8 Re-export",
            "src/alias.ts:9 Re-export",
            "src/features/search/deep/index.ts:1 Re-export",
            "src/index.ts:1 Re-export",
            ...[6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17].map(line => `src/json.ts:${line} Re-export`).sort(),
            "src/view.tsx:1 Re-export",
            "src/view.tsx:2 Re-export",
            "src/view.tsx:4 Re-export",
        ]);
    } finally {
        rmSync(dir, { recursive: true });
    }
});
