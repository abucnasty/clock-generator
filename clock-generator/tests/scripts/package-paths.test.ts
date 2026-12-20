import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { expect, it } from "vitest";

it("keeps every module path of a linted package inside the package", () => {
    const dir = mkdtempSync(join(tmpdir(), "package-paths-"));
    const outside = mkdtempSync(join(tmpdir(), "package-paths-outside-"));
    try {
        for (const folder of ["src/ok", "scripts", "node_modules", "dist"]) mkdirSync(join(dir, folder), { recursive: true });
        writeFileSync(join(outside, "index.d.ts"), "export {};");
        symlinkSync(join(outside, "index.d.ts"), join(dir, "src/leak.ts"));
        symlinkSync(outside, join(dir, "node_modules/linked"));
        writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
            compilerOptions: { module: "ESNext", moduleResolution: "bundler", paths: { "@/*": ["./src/*"], "foreign/*": ["../other/*"], linked: ["./node_modules/linked/file"] } },
        }));
        writeFileSync(join(dir, "src/a.ts"), [
            'import type { T } from "../../out/types";',
            'export * from "../../out/re";',
            'import raw from "../../out/data.json?raw";',
            'const lazy = () => import("../../out/lazy");',
            'const glob = import.meta.glob(["./ok/*.ts", "!../../out/**/*.ts"]);',
            'const deep = import.meta.glob("./**/../../../out/*.ts");',
            'type U = typeof import("../../out/type-arg");',
            'import alias from "@/../../out/alias";',
            'import climb from "./inner/../../../out/climb";',
            'vi.mock("../../out/mocked");',
            'const url = new URL("../../out/file.txt", import.meta.url);',
            'const template = import(`../../out/${name}`);',
            `import sibling from "../../${basename(dir)}-x/file";`,
            'import "./leak";',
            'import "@/leak";',
            'import "/src/leak";',
            'import "linked/index";',
            // Deliberate negative probes: each line below stays inside or is not a module path.
            'import inside from "../inside";',
            'import root from "..";',
            'import data from "./ok/data.json?raw";',
            'const ok = import.meta.glob("../src/**/*.ts");',
            'const words = "../../out/plain"; describe("../../out/name", () => {});',
            '// import commented from "../../out/comment";',
            'import pkg from "react";',
            'const where = new URL("../../out/elsewhere", base);',
        ].join("\n"));
        writeFileSync(join(dir, "scripts/tool.cjs"), [
            'const lib = require("../../out/lib.cjs");',
            'const manifest = require.resolve("../package.json");',
            '/** @type {import("../../out/jsdoc").T} */',
            "let value;",
        ].join("\n"));
        writeFileSync(join(dir, "vite.config.ts"), [
            '/// <reference path="../out/types.d.ts" />',
            'import config from "../out/config";',
            'import linked from "./node_modules/linked/index.js";',
            'import fromRoot from "/src/ok/data";',
            'declare module "../out/augmented" {}',
            'const resolved = import.meta.resolve("../out/resolved");',
        ].join("\n"));
        // Generated and installed folders are not scanned.
        writeFileSync(join(dir, "dist/out.js"), 'import "../../out/built";');
        writeFileSync(join(dir, "node_modules/x.js"), 'require("../../out/installed");');

        const run = spawnSync(process.execPath, [resolve("scripts/engine-boundaries.js"), join(dir, "tsconfig.json")], { encoding: "utf8" });
        expect(run.status).toBe(1);
        expect(run.stderr.split("\n").filter(line => line.includes("Alias leaves"))).toEqual([
            "tsconfig.json Alias leaves the package: foreign/* → ../other/*",
            "tsconfig.json Alias leaves the package: linked → ./node_modules/linked/file",
        ]);
        const found = [...run.stderr.matchAll(/^(\S+:\d+) Module path leaves the package: (\S+)\. Keep/gm)].map(([, at, path]) => at + " " + path);
        expect(found.sort()).toEqual([
            "scripts/tool.cjs:1 ../../out/lib.cjs",
            "scripts/tool.cjs:3 ../../out/jsdoc",
            "src/a.ts:1 ../../out/types",
            "src/a.ts:10 ../../out/mocked",
            "src/a.ts:11 ../../out/file.txt",
            "src/a.ts:12 ../../out/*",
            `src/a.ts:13 ../../${basename(dir)}-x/file`,
            "src/a.ts:14 ./leak",
            "src/a.ts:15 @/leak",
            "src/a.ts:16 /src/leak",
            "src/a.ts:2 ../../out/re",
            "src/a.ts:3 ../../out/data.json?raw",
            "src/a.ts:4 ../../out/lazy",
            "src/a.ts:5 !../../out/**/*.ts",
            "src/a.ts:6 ./**/../../../out/*.ts",
            "src/a.ts:7 ../../out/type-arg",
            "src/a.ts:8 @/../../out/alias",
            "src/a.ts:9 ./inner/../../../out/climb",
            "vite.config.ts:1 ../out/types.d.ts",
            "vite.config.ts:2 ../out/config",
            "vite.config.ts:3 ./node_modules/linked/index.js",
            "vite.config.ts:5 ../out/augmented",
            "vite.config.ts:6 ../out/resolved",
        ]);
    } finally {
        rmSync(dir, { recursive: true });
        rmSync(outside, { recursive: true });
    }
});

it("keeps Node and fixture readers out of product UI, including through local helpers", () => {
    const dir = mkdtempSync(join(tmpdir(), "ui-paths-"));
    try {
        for (const folder of ["src/test", "src/worker", "scripts"]) mkdirSync(join(dir, folder), { recursive: true });
        writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
            compilerOptions: { paths: { "@/*": ["./src/*"] } },
            include: ["src"],
        }));
        writeFileSync(join(dir, "src/app.ts"), [
            'import "clock-generator";',
            'import("clock-generator/node");',
            'import "clock-generator/testing";',
            'import("clock-generator/test-data");',
            'import "clock-generator/resources/data-filtered.json?raw";',
            'import("node:fs");',
            'import "@/test/bridge";',
            'import "/scripts/root";',
            'import "clock-generator/light";',
            'import type { Config } from "clock-generator/browser";',
        ].join("\n"));
        writeFileSync(join(dir, "src/test/bridge.ts"), 'import("../../scripts/shared");');
        writeFileSync(join(dir, "scripts/root.ts"), 'import "node:path";');
        writeFileSync(join(dir, "scripts/shared.ts"), [
            'import "clock-generator/committed-data";',
            'import(`clock-generator/test-data/import/${name}.json`);',
        ].join("\n"));
        writeFileSync(join(dir, "src/worker/simulation.worker.ts"), 'import("clock-generator/worker-engine"); import "clock-generator/search-route";');
        writeFileSync(join(dir, "src/app.test.ts"), 'import "clock-generator/testing"; import "./test/data";');
        writeFileSync(join(dir, "src/test/data.ts"), 'import "clock-generator/test-data";');
        writeFileSync(join(dir, "scripts/read.mjs"), 'import "node:fs"; import.meta.resolve("clock-generator/resources/data-filtered.json");');

        const run = spawnSync(process.execPath, [resolve("scripts/engine-boundaries.js"), join(dir, "tsconfig.json")], { encoding: "utf8" });
        expect(run.status).toBe(1);
        expect(run.stderr.trim().split(/\r?\n/).sort()).toEqual([
            "scripts/root.ts:1 Product UI cannot import: node:path.",
            "scripts/shared.ts:1 Product UI cannot import: clock-generator/committed-data.",
            "scripts/shared.ts:2 Product UI cannot import: clock-generator/test-data/import/*.",
            "src/app.ts:1 Product UI cannot import: clock-generator.",
            "src/app.ts:2 Product UI cannot import: clock-generator/node.",
            "src/app.ts:3 Product UI cannot import: clock-generator/testing.",
            "src/app.ts:4 Product UI cannot import: clock-generator/test-data.",
            "src/app.ts:5 Product UI cannot import: clock-generator/resources/data-filtered.json?raw.",
            "src/app.ts:6 Product UI cannot import: node:fs.",
        ]);
    } finally {
        rmSync(dir, { recursive: true });
    }
});
