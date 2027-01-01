import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { exports as declared } from "../../package.json";

const table = {
    "loose files": { "helpers.ts": "every area uses it" },
    "private modules": { alternatives: ["explore"] },
};
const files = ["helpers.ts", "alternatives/explore.ts", "alternatives/tasks.ts", "alternatives/odd.test.ts", "trial/trial.ts"];
const empty = (names: string[]) => Object.fromEntries(names.map(name => ["src/crafting/" + name, "export {};"]));

/** Runs the script in a made-up engine: the four browser entries, a compiled file for each module, and these files */
function build(files: Record<string, string>) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "engine-areas-")));
    const write = (name: string, text: string) => {
        mkdirSync(dirname(join(dir, name)), { recursive: true });
        writeFileSync(join(dir, name), text);
    };
    try {
        const entries = Object.fromEntries(["browser", "light", "worker-engine", "search-route"].map(name => [`src/${name}/index.ts`, "export {};"]));
        for (const [name, text] of Object.entries({ ...entries, ...files })) {
            write(name, text);
            if (/^src\/.*(?<!\.test)\.ts$/.test(name)) write(name.replace(/^src(.*)\.ts$/, "dist$1.js"), "");
        }
        write("package.json", JSON.stringify({ exports: declared }));
        write("scripts/engine-areas.json", JSON.stringify(table));
        copyFileSync("tsconfig.build.json", join(dir, "tsconfig.build.json"));
        copyFileSync("scripts/engine-boundaries.js", join(dir, "scripts/engine-boundaries.js"));
        mkdirSync(join(dir, "node_modules"));
        symlinkSync(dirname(require.resolve("typescript/package.json")), join(dir, "node_modules/typescript"), "junction");
        const run = spawnSync(process.execPath, ["scripts/engine-boundaries.js"], { cwd: dir, encoding: "utf8" });
        return { status: run.status, errors: run.stderr.split(/\r?\n/).filter(Boolean).sort() };
    } finally {
        rmSync(dir, { recursive: true });
    }
}
const passes = { status: 0, errors: [] };

it("passes files in the folders of their areas, the loose file of the table and a hidden file", () => {
    expect(build(empty([...files, ".hidden"]))).toEqual(passes);
});

it("fails every other loose file, and tells where it goes", () => {
    const loose = ["new.ts", "new.test.ts", "new.generation.test.ts", "tasks.js", "explore.ts", "clocks.json"];
    const { status, errors } = build(empty([...files, ...loose]));
    expect(status).toBe(1);
    expect(errors).toEqual(loose.map(name =>
        `src/crafting/${name} lies in no area. Move it into the folder of the area that it belongs to, src/crafting/<area>/. CONTRIBUTING.md names the areas.`).sort());
});

it("fails a file of the table that is not in its place", () => {
    // A folder of another area, or one below the area's own, is not its place.
    const { status, errors } = build(empty(["trial/helpers.ts", "trial/explore.ts", "alternatives/deep/explore.ts"]));
    expect(status).toBe(1);
    expect(errors).toEqual([
        "scripts/engine-areas.json is out of date: explore.ts is not in src/crafting/alternatives/",
        "scripts/engine-areas.json is out of date: helpers.ts is not in src/crafting/",
    ]);
});

it("keeps a private module in its area", () => {
    const target = "alternatives/explore";
    const allowed = {
        ...empty(files),
        // these may import it
        "src/crafting/alternatives/tasks.ts": 'import "./explore.js";',
        "src/crafting/alternatives/deep/more.ts": `export type T = import("../../${target}").T;`,
        "src/crafting/plan/plan.test.ts": `import "../${target}";`,
        "tests/crafting/helper.ts": `import "../../src/crafting/${target}";`,
        "scripts/allowed.js": 'dist("crafting/alternatives/tasks.js"); // dist("crafting/alternatives/explore.js")',
    };
    expect(build(allowed)).toEqual(passes);

    const forbidden = {
        "src/crafting/helpers.ts": `import { x } from "./${target}";`,
        "src/crafting/trial/trial.ts": `import { x } from "../${target}";`,
        "src/crafting/plan/type.ts": `import type { T } from "../${target}";`,
        "src/crafting/plan/type-argument.ts": `export type T = import("../${target}").T;`,
        "src/crafting/plan/dynamic.ts": `const quote = /["\`]/; void import("../${target}");`,
        "src/crafting/plan/template.ts": `void import(\`../${target}\`);`,
        "src/crafting/plan/require.ts": `import explore = require("../${target}");`,
        "src/crafting/plan/index.ts": `export { x } from "../${target}";`,
        "src/crafting/graph/index.ts": `export type * as explore from "../${target}";`,
        "src/node/index.ts": `export * from "../crafting/${target}.js";`,
        "scripts/tool.js": `const { x } = dist("crafting/${target}.js");`,
        "scripts/deep/tool.js": `const { x } = dist('crafting/${target}');`,
        "scripts/deep/source.ts": `import "../../src/crafting/${target}";`,
    };
    const { status, errors } = build({ ...allowed, ...forbidden });
    expect(status).toBe(1);
    expect(errors).toEqual(Object.keys(forbidden).map(name => `${name}:1 Only src/crafting/alternatives/ may import its private module explore`).sort());
});

it("passes the real engine", () => {
    const run = spawnSync(process.execPath, ["scripts/engine-boundaries.js"], { encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
});

describe("the records of a saved build", () => {
    const records = ["src/entities/record/kind.ts", "src/entities/machine/record.ts", "src/blueprint-io/entity.ts", "src/build/format.ts", "src/build/edits/values.ts"];
    const others = ["src/config/schema.ts", "src/import/index.ts", "src/import/world.ts", "src/layout-build/read.ts", "src/entities/machine/machine.ts"];
    const engine = { ...empty(files), ...Object.fromEntries([...records, ...others].map(name => [name, "export {};"])) };

    it("may use the layers below them, the configuration and the game data", () => {
        expect(build({ ...engine,
            "src/entities/machine/record.ts": 'import "../record/kind"; import "../../config/schema";',
            "src/blueprint-io/entity.ts": 'import "../entities/machine/record";',
            "src/build/format.ts": 'import "../blueprint-io/entity"; import "../entities/record/kind"; import "../config/schema";',
            "src/build/edits/values.ts": 'import "../format"; import "../../blueprint-io/entity"; import "../../import/world";',
            "src/layout-build/read.ts": 'import "../build/format"; import "../build/edits/values";',
            "src/build/format.test.ts": 'import "../import/index";',
        })).toEqual(passes);
    });

    it.each([
        ["src/entities/record/kind.ts", 'import "../../blueprint-io/entity";'],
        ["src/entities/machine/record.ts", 'import "./machine";'],
        ["src/entities/machine/record.ts", 'import type { T } from "../../import/index";'],
        ["src/blueprint-io/entity.ts", 'import "../build/format";'],
        ["src/build/format.ts", 'import "../layout-build/read";'],
        ["src/build/format.ts", 'import type { T } from "./edits/values";'],
        ["src/build/format.ts", 'import "../import/world";'],
        ["src/build/edits/values.ts", 'import type { T } from "../../import/index";'],
    ])("%s may not have %s", (file, text) => {
        const { status, errors } = build({ ...engine, [file]: text });
        expect(status).toBe(1);
        expect(errors.join("\n")).toContain(`may not import this: ${file} → `);
    });
});

describe("the one way from the entities of a build to its rows", () => {
    const engine = { ...empty(files), ...Object.fromEntries(["src/resolve/resolve.ts", "src/import/index.ts", "src/import/assemble.ts", "src/layout-build/read.ts", "src/stored-build/read.ts"].map(name => [name, "export {};"])) };

    it("is between the steps of the import and what a paste and a saved build come in by", () => {
        expect(build({ ...engine,
            "src/resolve/resolve.ts": 'import "../import/assemble";',
            "src/import/index.ts": 'import "../resolve/resolve";',
            "src/layout-build/read.ts": 'import "../resolve/resolve";',
        })).toEqual(passes);
    });

    it.each([
        ["src/resolve/resolve.ts", 'import type { T } from "../layout-build/read";'],
        ["src/resolve/resolve.ts", 'import "../stored-build/read";'],
        ["src/resolve/resolve.ts", 'import type { T } from "../import/index";'],
        ["src/import/assemble.ts", 'import type { T } from "../resolve/resolve";'],
    ])("%s may not have %s", (file, text) => {
        const { status, errors } = build({ ...engine, [file]: text });
        expect(status).toBe(1);
        expect(errors.join("\n")).toContain(`may not import this: ${file} → `);
    });

    it("is also the only one that runs a step which calculates rows, though others may name its types", () => {
        const step = { ...engine, "src/import/geometry.ts": "export {};", "src/layout-build/read.ts": 'import type { T } from "../import/assemble";' };
        const compiled = 'require("../import/assemble"); require("../import/geometry");';
        expect(build({ ...step, "dist/resolve/resolve.js": compiled })).toEqual(passes);
        for (const file of ["dist/layout-build/read.js", "dist/stored-build/read.js"]) {
            const { status, errors } = build({ ...step, [file]: compiled });
            expect(status).toBe(1);
            expect(errors.join("\n")).toContain(`Only src/resolve/ may run a step that calculates rows: ${file} → dist/import/assemble`);
        }
    });
});
