import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { exports as declared } from "../../package.json";

const table = {
    "in no area": ["helpers"],
    alternatives: { files: ["explore", "tasks"], private: ["explore"], tests: ["odd.test"] },
    trial: { files: ["trial"] },
};
const loose = ["helpers.ts", "explore.ts", "tasks.ts", "odd.test.ts", "trial.ts"];
const moved = ["helpers.ts", "alternatives/explore.ts", "alternatives/tasks.ts", "alternatives/odd.test.ts", "trial/trial.ts"];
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

it.each([["loose", loose, ""], ["in the folder of the area", moved, "alternatives/"]])("passes the files of the table %s", (_, files, folder) => {
    expect(build({
        ...empty(files),
        [`src/crafting/${folder}tasks.test.ts`]: "export {};",
        [`src/crafting/${folder}explore.generation.test.ts`]: "export {};",
    })).toEqual(passes);
});

it("fails a loose file that the table does not know, and tells where it goes", () => {
    const unknown = ["new.ts", "new.test.ts", "new.generation.test.ts", "tasks.js", "tasks.other.test.ts"];
    const { status, errors } = build(empty([...loose, ...unknown]));
    expect(status).toBe(1);
    expect(errors).toEqual(unknown.map(name =>
        `src/crafting/${name} is in no area of scripts/engine-areas.json. Put it into the folder of its area: src/crafting/<area>/`).sort());
});

it("fails a file of the table that is in both places or in neither", () => {
    const twice = ["tasks.ts", "tasks.test.ts", "odd.test.ts"];
    const both = build(empty([...loose, "tasks.test.ts", ...twice.map(name => "alternatives/" + name)]));
    expect(both.status).toBe(1);
    expect(both.errors).toEqual(twice.map(name =>
        `scripts/engine-areas.json is out of date: ${name} is both in src/crafting/ and in src/crafting/alternatives/`).sort());

    // A folder of another area, or one below the area's own, is not its place.
    const neither = build(empty(["trial/tasks.ts", "alternatives/deep/explore.ts", "trial.ts"]));
    expect(neither.status).toBe(1);
    expect(neither.errors).toEqual([
        "scripts/engine-areas.json is out of date: explore.ts is neither in src/crafting/ nor in src/crafting/alternatives/",
        "scripts/engine-areas.json is out of date: helpers.ts is not in src/crafting/",
        "scripts/engine-areas.json is out of date: odd.test.ts is neither in src/crafting/ nor in src/crafting/alternatives/",
        "scripts/engine-areas.json is out of date: tasks.ts is neither in src/crafting/ nor in src/crafting/alternatives/",
    ]);
});

it.each([["before", loose, "explore"], ["after", moved, "alternatives/explore"]])("keeps a private module in its area %s the move", (_, files, target) => {
    const trial = files[4];
    const from = (specifier: string) => ({
        // these may import it
        ["src/crafting/" + files[2]]: `import "${specifier}";`,
        "src/crafting/alternatives/deep/more.ts": `export type T = import("../../${target}").T;`,
        "src/crafting/plan/plan.test.ts": `import "../${target}";`,
        "tests/crafting/helper.ts": `import "../../src/crafting/${target}";`,
        "scripts/allowed.js": 'dist("crafting/tasks.js"); // dist("crafting/explore.js")',
    });
    const allowed = { ...empty(files), ...from(target === "explore" ? "./explore" : "./explore.js") };
    expect(build(allowed)).toEqual(passes);

    const forbidden = {
        ["src/crafting/" + trial]: `import { x } from "${trial === "trial.ts" ? "./" : "../"}${target}";`,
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
