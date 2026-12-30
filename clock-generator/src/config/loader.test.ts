import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { loadConfigFromFile, parseConfig, parseConfigSafe } from "./loader";
import { ConfigFormatError, configFormatMessage } from "./format";
import { ConfigValidationError } from "./errors";
import { BeltType } from "../common/entity-types";
import { MiningDrillType } from "../entities";

const item = (name: string) => ({ name, quality: "normal" as const });

const baseConfig = (overrides: Record<string, unknown> = {}) => ({
    belts: [],
    inserters: [],
    machines: [],
    setpoint: { copies: 1, items_per_second: 1, item: item("iron-gear-wheel") },
    ...overrides,
});

const jsonConfig = (overrides: Record<string, unknown> = {}) => JSON.stringify(baseConfig(overrides));

const beltEntry = (type: string, lanes = [{ ingredient: item("iron-plate"), stack_size: 1 }, { ingredient: null, stack_size: 1 }]) => ({
    id: 1,
    lanes,
    type,
});

const drillEntry = (overrides: Record<string, unknown> = {}) => ({
    id: 1,
    mined_item_name: item("iron-ore"),
    speed_bonus: 0,
    productivity: 0,
    target: { id: 1, type: "machine" },
    type: "electric-mining-drill",
    ...overrides,
});

const parseValidationError = (json: string): Promise<ConfigValidationError> => parseConfig(json).then(() => expect.fail("Should have thrown"), (error: unknown) => {
    expect(error).toBeInstanceOf(ConfigValidationError);
    return error as ConfigValidationError;
});

describe("parseConfig", () => {
    describe("valid configurations", () => {
        it("reads a denominator-first rate through the JSON file entry", async () => {
            const json = jsonConfig({
                setpoint: { copies: 2.25, items_per_second: { denominator: 7, numerator: 16 }, item: item("iron-gear-wheel") },
            });
            const parsed = await parseConfig(json);
            expect(JSON.stringify(parsed.setpoint.items_per_second)).toBe('{"numerator":16,"denominator":7}');
            expect(parsed.setpoint.copies).toBe(2.25);
        });

        it("should parse a minimal valid config", async () => {
            const config = await parseConfig(jsonConfig({
                setpoint: { copies: 2, items_per_second: 1.5, item: item("electronic-circuit") },
            }));

            expect(config.setpoint.item).toEqual(item("electronic-circuit"));
            expect(config.setpoint.items_per_second).toBe(1.5);
            expect(config.setpoint.copies).toBe(2);
            expect(config.machines).toEqual([]);
            expect(config.inserters).toEqual([]);
            expect(config.belts).toEqual([]);
            expect(config.drills).toBeUndefined();
            expect(config.overrides).toBeUndefined();
            expect(config.chests).toBeUndefined();
        });

        it("should parse a config with machines", async () => {
            const config = await parseConfig(jsonConfig({
                machines: [{
                    crafting_speed: 1.25,
                    id: 1,
                    productivity: 0.5,
                    recipe: item("iron-gear-wheel"),
                    prototype: "assembling-machine-3",
                }],
                setpoint: { copies: 1, items_per_second: 2, item: item("iron-gear-wheel") },
            }));

            expect(config.machines).toHaveLength(1);
            expect(config.machines[0]).toEqual({
                id: 1,
                recipe: item("iron-gear-wheel"),
                productivity: 0.5,
                crafting_speed: 1.25,
                prototype: "assembling-machine-3",
            });
        });

        it("should parse a config with inserters (belt source)", async () => {
            const config = await parseConfig(jsonConfig({
                inserters: [{ sink: { id: 1, type: "machine" }, source: { id: 1, type: "belt" }, stack_size: 3 }],
                setpoint: { copies: 1, items_per_second: 1, item: item("electronic-circuit") },
            }));

            expect(config.inserters).toHaveLength(1);
            expect(config.inserters[0].source).toEqual({ type: "belt", id: 1, pickup_length: 1 });
            expect(config.inserters[0].sink).toEqual({ type: "machine", id: 1 });
            expect(config.inserters[0].stack_size).toBe(3);
        });

        it("should parse a config with inserters (machine to machine)", async () => {
            const config = await parseConfig(jsonConfig({
                inserters: [{
                    filters: [item("iron-plate"), item("copper-plate")],
                    overrides: { animation: { pickup_duration_ticks: 10 } },
                    sink: { id: 2, type: "machine" },
                    source: { id: 1, type: "machine" },
                    stack_size: 4,
                }],
                setpoint: { copies: 1, items_per_second: 1, item: item("electronic-circuit") },
            }));

            expect(config.inserters[0].source).toEqual({ type: "machine", id: 1 });
            expect(config.inserters[0].sink).toEqual({ type: "machine", id: 2 });
            expect(config.inserters[0].filters).toEqual([item("iron-plate"), item("copper-plate")]);
            expect(config.inserters[0].overrides?.animation?.pickup_duration_ticks).toBe(10);
        });

        it("should refuse a config with a belt of one lane", async () => {
            // every belt lists two lanes; a lane with no item has ingredient null
            const json = jsonConfig({
                belts: [beltEntry("express-transport-belt", [{ ingredient: item("iron-plate"), stack_size: 4 }])],
                setpoint: { copies: 1, items_per_second: 1, item: item("electronic-circuit") },
            });

            await expect(parseConfig(json)).rejects.toThrow(ConfigValidationError);
        });

        it("should parse a config with belts (two lanes)", async () => {
            const config = await parseConfig(jsonConfig({
                belts: [beltEntry("turbo-transport-belt", [
                    { ingredient: item("iron-plate"), stack_size: 4 },
                    { ingredient: item("copper-plate"), stack_size: 4 },
                ])],
                setpoint: { copies: 1, items_per_second: 1, item: item("electronic-circuit") },
            }));

            expect(config.belts[0].lanes).toHaveLength(2);
            expect(config.belts[0].lanes[1]).toEqual({ ingredient: item("copper-plate"), stack_size: 4 });
        });

        it("should parse a config with drills", async () => {
            const config = await parseConfig(jsonConfig({
                drills: { configs: [drillEntry({ speed_bonus: 0.5, productivity: 500 })] },
                setpoint: { copies: 1, items_per_second: 1, item: item("iron-plate") },
            }));

            expect(config.drills).toBeDefined();
            expect(config.drills?.configs).toHaveLength(1);
            expect(config.drills?.configs[0]).toEqual({
                id: 1,
                type: "electric-mining-drill",
                mined_item_name: item("iron-ore"),
                speed_bonus: 0.5,
                productivity: 500,
                target: { type: "machine", id: 1 },
            });
        });

        it("should parse a config with overrides", async () => {
            const config = await parseConfig(jsonConfig({
                overrides: { terminal_swing_count: 10 },
                setpoint: { copies: 1, items_per_second: 1, item: item("electronic-circuit") },
            }));

            expect(config.overrides?.terminal_swing_count).toBe(10);
        });

        const armConfig = (overrides: object) => jsonConfig({
            inserters: [{ overrides, sink: { id: 1, type: "machine" }, source: { id: 1, type: "belt" }, stack_size: 4 }],
        });
        const drillConfig = (overrides: object) => jsonConfig({
            drills: { configs: [drillEntry({ overrides, speed_bonus: 0.5, productivity: 500 })] },
        });

        it.each([
            {
                name: "AUTO mode",
                enable_control: { mode: "AUTO" },
                expected: { mode: "AUTO" },
            },
            {
                name: "ALWAYS mode",
                enable_control: { mode: "ALWAYS" },
                expected: { mode: "ALWAYS" },
            },
            {
                name: "CLOCKED mode",
                enable_control: { mode: "CLOCKED", window_cycle_ticks: 500, ranges: [{ end: 100, start: 0 }, { end: 300, start: 200 }] },
                expected: { mode: "CLOCKED", window_cycle_ticks: 500, ranges: [{ start: 0, end: 100 }, { start: 200, end: 300 }] },
            },
            {
                name: "CLOCKED mode without optional window_cycle_ticks",
                enable_control: { mode: "CLOCKED", ranges: [{ end: 50, start: 0 }] },
                expected: { mode: "CLOCKED", ranges: [{ start: 0, end: 50 }] },
            },
        ])("should parse inserter enable_control override with $name", async ({ enable_control, expected }) => {
            const config = await parseConfig(armConfig({ enable_control }));
            const parsed = config.inserters[0].overrides?.enable_control;
            expect(parsed).toEqual(expected);
            if (parsed?.mode === "CLOCKED" && expected.window_cycle_ticks === undefined) {
                expect(parsed.window_cycle_ticks).toBeUndefined();
            }
        });

        it("should parse inserter with both animation and enable_control overrides", async () => {
            const config = await parseConfig(armConfig({
                animation: { pickup_duration_ticks: 15 },
                enable_control: { mode: "ALWAYS" },
            }));

            expect(config.inserters[0].overrides?.animation?.pickup_duration_ticks).toBe(15);
            expect(config.inserters[0].overrides?.enable_control?.mode).toBe("ALWAYS");
        });

        it.each([
            {
                name: "ALWAYS mode",
                enable_control: { mode: "ALWAYS" },
                expected: { mode: "ALWAYS" },
            },
            {
                name: "CLOCKED mode",
                enable_control: { mode: "CLOCKED", ranges: [{ end: 60, start: 10 }] },
                expected: { mode: "CLOCKED", ranges: [{ start: 10, end: 60 }] },
            },
        ])("should parse drill enable_control override with $name", async ({ enable_control, expected }) => {
            const config = await parseConfig(drillConfig({ enable_control }));
            expect(config.drills?.configs[0].overrides?.enable_control).toEqual(expected);
        });

        it("should parse all belt types", async () => {
            for (const belt_type of Object.values(BeltType)) {
                const config = await parseConfig(jsonConfig({ belts: [beltEntry(belt_type)] }));
                expect(config.belts[0].type).toBe(belt_type);
            }
        });

        it("should parse all drill types", async () => {
            for (const drill_type of Object.values(MiningDrillType)) {
                const config = await parseConfig(jsonConfig({ drills: { configs: [drillEntry({ type: drill_type })] } }));
                expect(config.drills?.configs[0].type).toBe(drill_type);
            }
        });
    });

    describe("validation errors", () => {
        it.each([
            {
                name: "missing required fields",
                json: jsonConfig({ setpoint: { item: item("electronic-circuit") } }),
            },
            {
                name: "invalid types",
                json: jsonConfig({ setpoint: { copies: 1, items_per_second: "not a number", item: item("electronic-circuit") } }),
            },
            {
                name: "invalid belt type",
                json: jsonConfig({ belts: [beltEntry("invalid-belt-type")] }),
            },
            {
                name: "invalid drill type",
                json: jsonConfig({ drills: { configs: [drillEntry({ type: "invalid-drill-type" })] } }),
            },
            {
                name: "invalid inserter source type",
                json: jsonConfig({ inserters: [{ sink: { id: 1, type: "machine" }, source: { id: 1, type: "invalid" }, stack_size: 1 }] }),
            },
        ])("should throw ConfigValidationError for $name", async ({ json }) => {
            await expect(parseConfig(json)).rejects.toThrow(ConfigValidationError);
        });

        it("should provide detailed error messages", async () => {
            const validation_error = await parseValidationError(jsonConfig({
                setpoint: { copies: 1, items_per_second: -1, item: item("electronic-circuit") },
            }));
            expect(validation_error.issues).toHaveLength(1);
            expect(validation_error.issues[0].path).toContain("items_per_second");
        });

        it("should report multiple errors", async () => {
            const validation_error = await parseValidationError(jsonConfig({
                machines: "not an array",
                setpoint: { items_per_second: "invalid", machines: -1, item: 123 },
            }));
            expect(validation_error.issues.length).toBeGreaterThan(1);
        });
    });

    describe("edge cases", () => {
        it("should handle empty arrays", async () => {
            const config = await parseConfig(jsonConfig());
            expect(config.machines).toEqual([]);
            expect(config.inserters).toEqual([]);
            expect(config.belts).toEqual([]);
        });

        it("should handle optional fields being omitted", async () => {
            const config = await parseConfig(jsonConfig({
                machines: [{ crafting_speed: 1, id: 1, productivity: 0, recipe: item("test") }],
            }));
            expect(config.machines[0]).not.toHaveProperty("type");
            expect(config.drills).toBeUndefined();
            expect(config.overrides).toBeUndefined();
        });

        it("should handle zero values where allowed", async () => {
            const config = await parseConfig(jsonConfig({
                drills: { configs: [drillEntry()] },
                machines: [{ crafting_speed: 1, id: 1, productivity: 0, recipe: item("test") }],
            }));
            expect(config.machines[0].productivity).toBe(0);
            expect(config.drills?.configs[0].productivity).toBe(0);
            expect(config.drills?.configs[0].speed_bonus).toBe(0);
        });
    });
});

describe("parseConfigSafe", () => {
    it("should return success result for valid config", async () => {
        const result = await parseConfigSafe(jsonConfig());

        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.config.setpoint.item).toEqual(item("iron-gear-wheel"));
        }
    });

    it("should return failure result for invalid config", async () => {
        const result = await parseConfigSafe(JSON.stringify({
            machines: [],
            setpoint: { item: item("iron-gear-wheel") },
        }));

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.error).toBeInstanceOf(ConfigValidationError);
            expect(result.error.issues.length).toBeGreaterThan(0);
        }
    });
});

describe("ConfigValidationError", () => {
    it("should format single error nicely", async () => {
        const validation_error = await parseValidationError(jsonConfig({
            setpoint: { copies: 1, items_per_second: 1, item: 123 },
        }));
        expect(validation_error.message).toContain("item");
    });

    it("should provide getFormattedIssues method", async () => {
        const validation_error = await parseValidationError(JSON.stringify({
            machines: [],
            setpoint: { item: item("iron-gear-wheel") },
        }));
        const formatted = validation_error.getFormattedIssues();
        expect(typeof formatted).toBe("string");
        expect(formatted.length).toBeGreaterThan(0);
    });
});

describe("a drop spot on a belt", () => {
    const inserter = (id: number, sink: object, source: object = { type: "machine", id: 1 }) =>
        ({ id, source, sink });
    const config = (inserters: object[]) => jsonConfig({
        belts: [{ id: 3, type: "turbo-transport-belt", lanes: [{ ingredient: item("utility-science-pack"), stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
        inserters,
        setpoint: { copies: 1, items_per_second: 1, item: item("utility-science-pack") },
    });
    const drop = (position: number) => ({ type: "belt", id: 3, drop: { lane: 1, position } });

    it("parses on the sink of every inserter that drops on the belt", async () => {
        const parsed = await parseConfig(config([inserter(1, drop(0.5)), inserter(2, drop(6.5))]));

        expect(parsed.inserters.map(it => it.sink)).toEqual([drop(0.5), drop(6.5)]);
    });

    it("takes a negative or fractional position, as only the distances between the positions count", async () => {
        const parsed = await parseConfig(config([inserter(1, drop(-94)), inserter(2, drop(-87.5))]));

        expect(parsed.inserters.map(it => it.sink)).toEqual([drop(-94), drop(-87.5)]);
    });

    it("is not needed: a config without it parses as before", async () => {
        const parsed = await parseConfig(config([inserter(1, { type: "belt", id: 3 })]));

        expect(parsed.inserters[0].sink).toEqual({ type: "belt", id: 3 });
    });

    it("is refused when some inserters that drop on the belt have it and others do not, naming the others", async () => {
        const result = await parseConfigSafe(config([
            inserter(1, drop(0.5)),
            inserter(2, { type: "belt", id: 3 }),
            inserter(5, { type: "belt", id: 3 }),
        ]));

        expect(result.success).toBe(false);
        if (!result.success) {
            const message = result.error.getFormattedIssues();
            expect(message).toContain("Belt 3: inserter 2, 5");
            expect(message).toContain("without `drop`");
        }
    });

    it("is refused on a lane that is not 1 or 2", async () => {
        const result = await parseConfigSafe(config([inserter(1, { type: "belt", id: 3, drop: { lane: 3, position: 1 } })]));

        expect(result.success).toBe(false);
    });

    it("is refused on the source of an inserter", async () => {
        const result = await parseConfigSafe(config([
            inserter(1, { type: "machine", id: 2 }, { type: "belt", id: 3, drop: { lane: 1, position: 1 } }),
        ]));

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.error.getFormattedIssues()).toContain("belongs on the sink, not on the source");
        }
    });
});

describe("loadConfigFromFile and the format key", () => {
    const gear = item("iron-gear-wheel");
    const build = { setpoint: { item: gear, items_per_second: 1, copies: 1 }, machines: [], inserters: [], belts: [] };
    const withFile = async (text: string, run: (file: string) => Promise<void>) => {
        const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "config-format-"));
        const file = path.join(dir, "build.json");
        try {
            await fs.promises.writeFile(file, text);
            await run(file);
        } finally {
            await fs.promises.rm(dir, { recursive: true, force: true });
        }
    };

    function clockedFile(ranges: object[], window_cycle_ticks?: number) {
        const overrides = { enable_control: { mode: "CLOCKED", ranges, window_cycle_ticks } };
        const ore = { name: "iron-ore", quality: "normal" };
        return JSON.stringify({ format: 2, ...build,
            chests: [{ id: 1, type: "buffer-chest", storage_size: 48, item_filter: ore }],
            drills: { configs: [{ id: 1, type: "electric-mining-drill", mined_item_name: ore, speed_bonus: 0, productivity: 0,
                target: { type: "chest", id: 1 }, overrides }] },
            inserters: [{ source: { id: 1, type: "chest" }, sink: { id: 1, type: "machine" }, stack_size: 4, overrides }],
        });
    }

    it.each([
        [{ start: 0, end: 0 }],
        [{ start: 4, end: 4 }],
        [{ start: 0, end: 1 }],
        [{ start: 3, end: 2 }], // already accepted by format 2, preserved as written
    ])("preserves a CLOCKED range %j without an explicit period", range =>
        withFile(clockedFile([range]), async file => {
            const config = await loadConfigFromFile(file);
            const expected = { mode: "CLOCKED", ranges: [range] };
            expect(config.inserters[0].overrides?.enable_control).toEqual(expected);
            expect(config.drills?.configs[0].overrides?.enable_control).toEqual(expected);
        }));

    it.each([
        { period: 1, ranges: [{ start: 0, end: 0 }] },
        { period: 8, ranges: [{ start: 6, end: 7 }, { start: 0, end: 0 }] },
    ])("keeps tick zero in a $period-tick CLOCKED cycle", async ({ period, ranges }) => {
        await withFile(clockedFile(ranges, period), async file => {
            const config = await loadConfigFromFile(file);
            const expected = { mode: "CLOCKED", ranges, window_cycle_ticks: period };
            expect(config.inserters[0].overrides?.enable_control).toEqual(expected);
            expect(config.drills?.configs[0].overrides?.enable_control).toEqual(expected);
        });
    });

    it("rejects invalid CLOCKED bounds even alongside a valid window", async () => {
        const valid = { start: 1, end: 1 };
        for (const range of [{ start: 1, end: 0 }, { start: -1, end: 1 }, { start: 0, end: -1 },
            { start: 0.5, end: 1 }, { start: 0, end: 0.5 }, { start: 0 }, { end: 0 }, { start: 0, end: "0" }]) {
            await expect(parseConfig(clockedFile([valid, range]))).rejects.toBeInstanceOf(ConfigValidationError);
        }
        await expect(parseConfig(clockedFile([]))).rejects.toBeInstanceOf(ConfigValidationError);
        await expect(parseConfig(clockedFile([valid], 0))).rejects.toBeInstanceOf(ConfigValidationError);
    });

    it("loads a file of this format, and the parsed configuration has no key", () => withFile(JSON.stringify({ format: 2, ...build }), async file => {
        const config = await loadConfigFromFile(file);
        expect(config.setpoint.item).toEqual(gear);
        expect("format" in config).toBe(false);
    }));

    it("refuses a file without the key in one line, as no longer supported", () => withFile(JSON.stringify(build), async file => {
        const refused = await loadConfigFromFile(file).then(() => null, (error: unknown) => error);
        expect(refused).toBeInstanceOf(ConfigFormatError);
        expect((refused as ConfigFormatError).problem).toBe("old");
        expect((refused as ConfigFormatError).message).toBe(`${file}: ${configFormatMessage("old")}`);
    }));

    it("refuses a format 1 file before its contents are read", () => withFile(JSON.stringify({ format: 1, ...build }), async file => {
        await expect(loadConfigFromFile(file)).rejects.toMatchObject({
            name: "ConfigFormatError", problem: "old", message: expect.stringContaining("before 0.34.0"),
        });
    }));

    it("refuses a file of a newer format", () => withFile(JSON.stringify({ format: 4, ...build }), async file => {
        await expect(loadConfigFromFile(file)).rejects.toMatchObject({ name: "ConfigFormatError", problem: "newer" });
    }));

    it.each(["3.0", "3.7", "4.0", 3])("says of a build of the Layout view with format %j that the command line does not read it", format => withFile(JSON.stringify({ format, entities: [] }), async file => {
        await expect(loadConfigFromFile(file)).rejects.toMatchObject({
            name: "ConfigFormatError", problem: "layout", message: expect.stringContaining("the command line does not read this kind of build"),
        });
    }));

    it("refuses a text that is no format", () => withFile(JSON.stringify({ format: "2", ...build }), async file => {
        await expect(loadConfigFromFile(file)).rejects.toMatchObject({ problem: "wrong", message: `${file}: The field format of this build has a wrong value.` });
    }));

    it("gives a file that is not JSON the JSON message, never the format's", () => withFile("{ not json", async file => {
        await expect(loadConfigFromFile(file)).rejects.toThrow(/not valid JSON/);
    }));

    it("leaves parseConfig without the test: a configuration built in code needs no key", async () => {
        expect((await parseConfig(JSON.stringify(build))).setpoint.item).toEqual(gear);
    });
});
