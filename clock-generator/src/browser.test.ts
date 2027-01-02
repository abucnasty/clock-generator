import fs from "fs";
import { builtinModules } from "module";
import path from "path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * The modules source code still requires once compiled, as tsc leaves out the imports only types use. A dynamic
 * import keeps the quotes of the source, so either quote is matched.
 */
function importsOf(source: string): string[] {
    const output = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    return [...output.matchAll(/require\((["'])([^"']+)\1\)/g)].map(it => it[2]);
}

function resolveSource(from: string, specifier: string): string {
    const base = path.resolve(path.dirname(from), specifier);
    const candidate = [`${base}.ts`, path.join(base, "index.ts")].find(it => fs.existsSync(it));
    if (!candidate) {
        throw new Error(`Cannot resolve ${specifier} from ${from}`);
    }
    return candidate;
}

const file_imports = new Map<string, string[]>();
function importsOfFile(file: string): string[] {
    let list = file_imports.get(file);
    if (!list) {
        list = importsOf(fs.readFileSync(file, "utf-8"));
        file_imports.set(file, list);
    }
    return list;
}

/** Every import in the module graph of the entry, with the file that makes it; the relative ones are followed */
function importsReachedFrom(entry: string): { file: string, specifier: string }[] {
    const seen = new Set<string>();
    const found: { file: string, specifier: string }[] = [];
    const visit = (file: string) => {
        if (seen.has(file)) return;
        seen.add(file);
        for (const specifier of importsOfFile(file)) {
            found.push({ file: path.relative(__dirname, file), specifier });
            // a JSON file (the engine's package.json, for its version) imports nothing
            if (specifier.startsWith(".") && !specifier.endsWith(".json")) {
                visit(resolveSource(file, specifier));
            }
        }
    };
    visit(entry);
    return found;
}

/** Every Node built-in the module graph of the entry reaches, with the file that imports it */
function nodeBuiltinsReachedFrom(entry: string): string[] {
    const builtins = new Set(builtinModules);
    return importsReachedFrom(entry)
        .filter(({ specifier }) => specifier.startsWith("node:") || builtins.has(specifier.split("/")[0]))
        .map(({ file, specifier }) => `${file} imports ${specifier}`);
}

describe("the browser entry", () => {
    it.each(["browser", "search-route"])("%s reaches no Node built-in module", entry => {
        expect(nodeBuiltinsReachedFrom(path.join(__dirname, entry, "index.ts"))).toEqual([]);
    });

    it("finds the fs import that the Node entry reaches", () => {
        expect(nodeBuiltinsReachedFrom(path.join(__dirname, "index.ts"))).toContain("data/factorio-data-file.ts imports fs");
    });

    it("finds dynamic imports in single quotes", () => {
        expect(importsOf("export const inflate = () => import('zlib');")).toEqual(["zlib"]);
    });
});

it("the edits of a build of records reach no package and no game data, since the page's main thread is to load them", () => {
    const folder = path.join(__dirname, "build", "edits");
    const edits = fs.readdirSync(folder).filter(file => file.endsWith(".ts") && !file.endsWith(".test.ts"));
    expect(edits).toContain("values.ts");
    const reached = edits.flatMap(file => importsReachedFrom(path.join(folder, file)));
    expect(reached.filter(({ specifier }) => !specifier.startsWith(".") && specifier !== "fp-ts/Option" || specifier.endsWith(".json"))).toEqual([]);
    expect(reached.filter(({ specifier }) => /\/record$|\/schema/.test(specifier))).toEqual([]);
});

describe("the light entry", () => {
    it("reaches only a few small modules and no package but fp-ts/Option", () => {
        const files = new Set(importsReachedFrom(path.join(__dirname, "light", "index.ts")).map(({ file, specifier }) =>
            specifier.startsWith(".") ? path.relative(__dirname, resolveSource(path.join(__dirname, file), specifier)) : specifier));
        expect([...files].sort()).toEqual([
            "blueprint-io/references.ts",
            "build/edits/additions.ts",
            "build/edits/beacon-reach.ts",
            "build/edits/belt-changes.ts",
            "build/edits/belt-line.ts",
            "build/edits/belt-statements.ts",
            "build/edits/carried-belts.ts",
            "build/edits/draw-belt.ts",
            "build/edits/edited-build.ts",
            "build/edits/entities.ts",
            "build/edits/head.ts",
            "build/edits/inserter-ends.ts",
            "build/edits/modules.ts",
            "build/edits/of-read.ts",
            "build/edits/one-step.ts",
            "build/edits/places.ts",
            "build/edits/records.ts",
            "build/edits/refusals.ts",
            "build/edits/room.ts",
            "build/edits/standing.ts",
            "build/edits/takers.ts",
            "build/edits/turn.ts",
            "build/edits/values.ts",
            "build/edits/vehicles.ts",
            "build/format.ts",
            "common/assert.ts",
            "common/beacon-area.ts",
            "common/belt-pickup-layout.ts",
            "common/belt-stretch.ts",
            "common/compare-by.ts",
            "common/connected-components.ts",
            "common/enable-control-types.ts",
            "common/entity-label.ts",
            "common/entity-types.ts",
            "common/exact-rational.ts",
            "common/group-by.ts",
            "common/rule-constants.ts",
            "common/strong-components.ts",
            "common/subtick-window-cycle.ts",
            "config/belt-buffer.ts",
            "config/chest-filters.ts",
            "config/copies-value.ts",
            "config/format.ts",
            "config/inserter-filters.ts",
            "config/output-line-advisories.ts",
            "config/output-lines-at-setpoint.ts",
            "config/pasted-build.ts",
            "config/removed-cargo.ts",
            "config/research-values.ts",
            "config/row-numbers.ts",
            "config/setpoint-rate.ts",
            "config/setpoint-refusal.ts",
            "config/shared-room.ts",
            "config/slot-markers.ts",
            "config/splitter-feeds.ts",
            "config/stated-lane.ts",
            "crafting/alternatives/copies-layer-task.ts",
            "crafting/alternatives/product-status.ts",
            "crafting/alternatives/region-layer-task.ts",
            "crafting/alternatives/staged-capture.ts",
            "crafting/alternatives/takt-witness-task.ts",
            "crafting/assessment/proof-ledger.ts",
            "crafting/candidates/coordinated-sources-parts.ts",
            "crafting/clock/strategy-catalog.ts",
            "crafting/explain/refused-clock.ts",
            "crafting/explain/why-not-stable.ts",
            "crafting/generate/fill-report.ts",
            "crafting/generate/output-swing-pass.ts",
            "crafting/generate/tighten-selected-task.ts",
            "crafting/installation/combinator-letters.ts",
            "crafting/installation/rounded-windows.ts",
            "crafting/installation/wiring-summary.ts",
            "crafting/names/entity-name.ts",
            "crafting/names/machine-name.ts",
            "crafting/run-log/find-preview-events.ts",
            "crafting/run-log/maker-log.ts",
            "crafting/run-log/tick-ledger.ts",
            "crafting/search/index.ts",
            "crafting/search/models/ordinary.ts",
            "crafting/search/models/prism.ts",
            "crafting/search/ordinary/displaced-clock.ts",
            "crafting/search/ordinary/gates.ts",
            "crafting/search/ordinary/neighbour-clocks.ts",
            "crafting/search/ordinary/planner.ts",
            "crafting/search/ordinary/selected-check.ts",
            "crafting/search/ordinary/stages.ts",
            "crafting/search/rank.ts",
            "crafting/search/verification/eligibility.ts",
            "crafting/search/verification/verification-signature.ts",
            "crafting/sequence/compact-history.ts",
            "crafting/shared-lanes/other-clocks.ts",
            "crafting/trial/every-start-limit.ts",
            "data-types/constants.ts",
            "data-types/fraction.ts",
            "data-types/map-extended.ts",
            "data/item-ref.ts",
            "entities/belt/belt-speed.ts",
            "entities/entity-type.ts",
            "entities/machine/machine-rule.ts",
            "entities/machine/machine-type.ts",
            "entities/record/hand-value.ts",
            "entities/record/kinds.ts",
            "entities/record/refusal.ts",
            "entities/traits/lane-ends.ts",
            "entities/traits/lane-facts.ts",
            "entities/traits/lane-role.ts",
            "entities/traits/prototype-traits.ts",
            "entities/traits/ratio.ts",
            "fp-ts/Option",
            "import/belt-lines.ts",
            "import/configuration-from-import.ts",
            "import/inserter-ends.ts",
            "import/outcome.ts",
            "import/research-templates.ts",
            "import/world.ts",
            "state/entity-status.ts",
            "state/factorio-state-names.ts",
            "state/reason-table.ts",
            "state/status-category.ts",
            "state/status-codes.ts",
        ]);
    });
});
