import fs from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { capturePreflightRefusal } from "../../../tests/crafting/plan/preflight-test-helpers";
import { CollectingLogger } from "../../common/logger";
import { FeasibilityError, InserterCoverageError } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { registerOutputLinesPreflight } from "../../config/output-lines-plan";
import type { Config } from "../../config/schema";
import { FactorioDataService } from "../../data/factorio-data-service";
import { DATA_FILE } from "../../node";
import { parseBundledData } from "../../data/bundled-data";
import { checkedBuildKey, PassedBuilds } from "./passed-builds";
import { runBuild } from "./unclocked-run-build";

/**
 * A build is checked before each run (`assertTheRunChecks`), and the clocks tried on it are answered by one check. The core
 * here refuses every request, so a run that reaches it passed the checks.
 */

type Outcome = { /** The error and what was logged */ refusal: string | null; checked: boolean };

/** Whether a run is refused before the core, and whether its build was checked: the first check looks the recipes up */
function askedFor(config: Config, cold_start = false): Outcome {
    const logger = new CollectingLogger();
    let checked = false;
    const findRecipe = FactorioDataService.findRecipe.bind(FactorioDataService);
    const lookups = vi.spyOn(FactorioDataService, "findRecipe").mockImplementation(recipe => {
        checked ||= new Error().stack!.includes("assertRecipesKnown");
        return findRecipe(recipe);
    });
    const { error, asked } = capturePreflightRefusal(() => runBuild(config, { logger, cold_start }));
    lookups.mockRestore();
    const logged = logger.getMessages().map(({ level, message }) => `\n${level}: ${message}`).join("");
    return { refusal: asked.length > 0 ? null : `${(error as Error).constructor.name}: ${(error as Error).message}${logged}`, checked };
}

/** A new object of a build that has passed as another object: this one passes without a check */
function passedBefore(config: Config): Config {
    askedFor(structuredClone(config));
    const build = structuredClone(config);
    expect(askedFor(build)).toEqual({ refusal: null, checked: false });
    return build;
}

type Path = (string | number)[];
type Node = Record<string | number, unknown>;

const at = (value: unknown, path: Path): unknown => path.reduce<unknown>((node, key) => (node as Node)[key], value);

/** Every value of a config that is no object or list, but the ticks of the clocks */
function leavesOf(value: unknown, path: Path = []): Path[] {
    if (typeof value !== "object" || value === null) return [path];
    if (path.at(-1) === "enable_control") return [[...path, "mode"]];
    return Object.entries(value).flatMap(([key, member]) => leavesOf(member, [...path, Array.isArray(value) ? Number(key) : key]));
}

/** Other values for a value: one near it, one far from it and none */
function othersFor(value: unknown): unknown[] {
    if (typeof value === "number") return [value + 1, value * 1000 + 7, undefined];
    if (typeof value === "boolean") return [!value, undefined];
    return value === null ? ["iron-plate", undefined] : ["something-else", undefined];
}

const clock = (start: number, end: number) => ({ mode: "CLOCKED" as const, ranges: [{ start, end }], window_cycle_ticks: 600 });

/** A build with a clock on every inserter and on every drill that may have one, and with each optional part of a config */
function clocked(config: Config, start = 0, end = 599): Config {
    const build = structuredClone(config);
    for (const inserter of build.inserters) inserter.overrides = { ...inserter.overrides, enable_control: clock(start, end) };
    for (const drill of build.drills?.configs ?? []) {
        if (drill.target.type !== "belt") drill.overrides = { ...drill.overrides, enable_control: clock(start, end) };
    }
    build.overrides = { ...build.overrides, terminal_swing_count: 4, judged_start: "cold" };
    build.pasted_build ??= { blueprint: "0text" };
    return build;
}

const samples = {} as Record<"DRILLS" | "DESTROYED" | "LINES" | "MACHINES", Config>;

beforeAll(async () => {
    samples.DRILLS = clocked(await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST));
    samples.DESTROYED = clocked(await loadConfigFromFile(config_paths.IRON_ORE_VOIDER_400_EXACT_SPEED));
    samples.LINES = clocked(await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_480));
    samples.MACHINES = clocked(await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240));
});

afterEach(() => registerOutputLinesPreflight(undefined));

describe("the checks of a build before its runs", () => {
    it.each(["DRILLS", "DESTROYED", "LINES", "MACHINES"] as const)("are made once for all the clocks tried on it: %s", name => {
        expect(askedFor(clocked(samples[name]))).toEqual({ refusal: null, checked: true });
        for (const end of [599, 7, 300]) expect(askedFor(clocked(samples[name], 3, end))).toEqual({ refusal: null, checked: false });
    });

    it.each(["DRILLS", "DESTROYED", "LINES", "MACHINES"] as const)("are made again for each part that is changed in place: %s", name => {
        // one place of each kind is enough: the other rows of a list have the same members
        const seen = new Set<string>();
        const paths = leavesOf(samples[name]).filter(path => {
            const kind = path.map(key => typeof key === "number" ? "*" : key).join(".");
            return !seen.has(kind) && seen.add(kind);
        });
        const refusals = new Set<string>();
        for (const path of paths) {
            const key = path.at(-1)!;
            for (const other of othersFor(at(samples[name], path))) {
                const build = passedBefore(samples[name]);
                (at(build, path.slice(0, -1)) as Node)[key] = other;
                const where = `${path.join(".")} = ${String(other)}`;
                const in_place = askedFor(build);
                expect(in_place.checked, where).toBe(true);
                const fresh = askedFor(structuredClone(build));
                // a new object is spared the checks only where the build itself passes
                if (!fresh.checked) expect([fresh.refusal, in_place.refusal], where).toEqual([null, null]);
                expect(in_place.refusal, where).toBe(fresh.refusal);
                if (fresh.refusal !== null) refusals.add(fresh.refusal);
            }
        }
        expect(refusals.size).toBeGreaterThan(name === "LINES" ? 5 : 10);
    });

    it("do not take a build to have passed by what its object was before", () => {
        const build = structuredClone(samples.MACHINES);
        expect(askedFor(build).refusal).toBeNull();
        for (const inserter of build.inserters) inserter.stack_size = 2;
        // the feasibility is found once for each object (`assertFeasible`), so the object still passes, checked each time
        for (let again = 0; again < 2; again++) expect(askedFor(build)).toEqual({ refusal: null, checked: true });
        const other = askedFor(structuredClone(build));
        expect(other.refusal).toContain(`${FeasibilityError.name}: No clock can hold this build's setpoint`);
        expect(other.checked).toBe(true);
    });

    it("refuse an object again that is changed in place after a refusal for its feasibility", () => {
        askedFor(structuredClone(samples.MACHINES));
        const build = structuredClone(samples.MACHINES);
        for (const inserter of build.inserters) inserter.stack_size = 2;
        const first = askedFor(build);
        expect(first.refusal).toContain(FeasibilityError.name);
        build.inserters = structuredClone(samples.MACHINES.inserters);
        expect(askedFor(build)).toEqual(first);
        expect(askedFor(structuredClone(build))).toEqual({ refusal: null, checked: false });
    });

    it("are made each time for a build that they refuse, with the same message", () => {
        const build = structuredClone(samples.MACHINES);
        build.inserters.splice(0, 1);
        const first = askedFor(build);
        expect(first.refusal).toContain(InserterCoverageError.name);
        expect(first.checked).toBe(true);
        for (let again = 0; again < 3; again++) expect(askedFor(build)).toEqual(first);
    });

    it("are made again for added and removed rows", () => {
        const refused: string[] = [];
        for (const name of ["machines", "drills", "inserters", "belts", "chests"] as const) {
            const rowsOf = (config: Config) => (name === "drills" ? config.drills!.configs : config[name]) as unknown[];
            const longer = passedBefore(samples.DRILLS);
            rowsOf(longer).push(structuredClone(rowsOf(longer)[0]));
            expect(askedFor(longer).checked, name).toBe(true);
            const build = passedBefore(samples.DRILLS);
            rowsOf(build).pop();
            const { refusal, checked } = askedFor(build);
            expect(checked, name).toBe(true);
            const fresh = askedFor(structuredClone(build)).refusal;
            expect(refusal, name).toBe(fresh);
            if (fresh !== null) refused.push(name);
        }
        expect(refused).toEqual(expect.arrayContaining(["machines", "drills", "inserters", "belts"]));
    });

    it("are made again where the enable windows of an inserter can no longer open", () => {
        const build = passedBefore(samples.MACHINES);
        build.inserters[0].overrides!.enable_control = clock(600, 700);
        const first = askedFor(build);
        expect(first.checked).toBe(true);
        expect(first.refusal).toContain("none of them can open in the window cycle of 600 ticks");
        expect(askedFor(structuredClone(build))).toEqual(first);
        build.inserters[0].overrides!.enable_control = clock(599, 700);
        expect(askedFor(structuredClone(build))).toEqual({ refusal: null, checked: false });
    });

    it("are made again for a run from another start", () => {
        const build = structuredClone(samples.DRILLS);
        askedFor(build);
        expect(askedFor(build).checked).toBe(false);
        expect([true, true, false].map(cold_start => askedFor(build, cold_start).checked)).toEqual([true, false, false]);
    });

    it("are made again on other game data", () => {
        const build = structuredClone(samples.MACHINES);
        askedFor(build);
        expect(askedFor(build).checked).toBe(false);
        const game_data = parseBundledData(fs.readFileSync(DATA_FILE, "utf-8"));
        const { [build.machines[0].recipe.name]: _recipe, ...recipe } = game_data.recipe;
        try {
            FactorioDataService.initialize({ ...game_data, recipe });
            expect(askedFor(build).refusal).toContain("UnknownRecipeError");
        } finally {
            FactorioDataService.initialize(game_data);
        }
        expect(askedFor(build)).toEqual({ refusal: null, checked: true });
    });

    it("are made again where the core's preflight of the output lines is another one", () => {
        const build = structuredClone(samples.LINES);
        askedFor(build);
        expect(askedFor(build).checked).toBe(false);
        registerOutputLinesPreflight(() => JSON.stringify({ ok: true, preflight: [] }));
        expect(askedFor(build).checked).toBe(true);
        expect(askedFor(build).checked).toBe(false);
    });

    it("tell apart the values that a JSON text writes alike", () => {
        const keyWith = (value: unknown) => {
            const build = structuredClone(samples.DRILLS);
            (build.machines[0] as Node).productivity = value;
            return checkedBuildKey(build, false);
        };
        const written = [null, undefined, 0, -0, {}, new Map(), new Set(), new Map([[1, 2]]), new Set([1]), "0", [undefined], [null], []].map(keyWith);
        expect(written).not.toContain(null);
        expect(new Set(written).size).toBe(written.length);
        // a build that holds a value without a text of its own is checked each time
        for (const value of [NaN, Infinity, -Infinity, () => 0, 1n, new Date(0)]) expect(keyWith(value)).toBeNull();
    });

    it("keep the whole control where the core's preflight cannot read its ticks", () => {
        const build = structuredClone(samples.MACHINES);
        askedFor(build);
        const control = build.inserters[0].overrides!.enable_control as ReturnType<typeof clock>;
        for (const start of [-0, NaN, Infinity]) {
            control.ranges[0].start = start;
            expect(askedFor(build).checked, String(start)).toBe(true);
        }
        // a window from Infinity never opens, so this object was refused, and a refused object is checked each time: ask for new ones
        control.ranges[0].start = 5;
        expect(askedFor(structuredClone(build)).checked).toBe(false);
        (control as Node).other = 1;
        expect(askedFor(structuredClone(build)).checked).toBe(true);
    });
});

describe("the builds kept as passed", () => {
    /** Whether each build is kept when it is asked for in turn; one that is not is kept from then on */
    const keptOf = (passed: PassedBuilds, keys: string[]) => keys.map(key => {
        const kept = passed.has(key);
        if (!kept) passed.keep(key);
        return kept;
    });

    it("are the last ones asked for, up to the limit", () => {
        expect(keptOf(new PassedBuilds(2, 100), ["a", "b", "a", "c", "a", "b"])).toEqual([false, false, true, false, true, false]);
    });

    it("hold no more text than the limit, and a build over it alone is not kept", () => {
        const passed = new PassedBuilds(10, 6);
        expect(keptOf(passed, ["aaa", "bbb", "aaa", "bbb"])).toEqual([false, false, true, true]);
        expect(keptOf(passed, ["cccc", "aaa", "bbb"])).toEqual([false, false, false]);
        expect(keptOf(passed, ["ddddddd", "ddddddd"])).toEqual([false, false]);
        expect(keptOf(passed, ["aaa", "aaa"])).toEqual([false, true]);
    });

    it("count a build once that is kept again", () => {
        const passed = new PassedBuilds(10, 6);
        passed.keep("aaa");
        passed.keep("aaa");
        expect(keptOf(passed, ["bbb", "aaa"])).toEqual([false, true]);
    });
});
