import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const src = path.resolve(__dirname, "../..");

/** The modules of src/crafting/ that a file loads, itself included, through every import that is left once tsc drops the types */
function craftingLoadedBy(entry: string): string[] {
    const seen = new Set<string>();
    const visit = (file: string) => {
        if (seen.has(file)) return;
        seen.add(file);
        const { outputText: compiled } = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } });
        for (const [, , specifier] of compiled.matchAll(/require\((["'])(\.[^"']+)\1\)/g)) {
            const base = path.resolve(path.dirname(file), specifier);
            if (!specifier.endsWith(".json")) visit(fs.existsSync(`${base}.ts`) ? `${base}.ts` : path.join(base, "index.ts"));
        }
    };
    visit(path.join(src, "crafting", `${entry}.ts`));
    return [...seen].map(file => path.relative(path.join(src, "crafting"), file).split(path.sep).join("/"))
        .filter(file => !file.startsWith("../")).sort();
}

it("loads the layout of shared lanes without the run backend, the trials or a judging module", () => {
    expect(craftingLoadedBy("shared-lanes/shared-lane-layout"))
        .toEqual(["names/entity-name.ts", "shared-lanes/shared-lane-lanes.ts", "shared-lanes/shared-lane-layout.ts"]);
    // the same walk finds the run backend behind the module that runs the copies
    expect(craftingLoadedBy("shared-lanes/shared-lane-model")).toContain("plan/run-backend.ts");
});
