import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { OLDER_BENDS, olderBendBuild } from "../../tests/config/older-bends";
import { config_paths } from "./config-paths";
import { CONFIG_FORMAT } from "./format";
import { normalizePickupCaptureConfig } from "./pickup-capture";
import { withReadablePastedBuild } from "./readable-pasted-build";
import { ConfigSchema, RepeatedUnitConfigSchema } from "./schema";

type Raw = Record<string, unknown>;

const ENGINE = path.resolve(__dirname, "../..");
const CONFIG_SAMPLES = path.join(ENGINE, "resources", "config-samples");
const object = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value);
const read = (file: string) => JSON.parse(fs.readFileSync(path.join(ENGINE, file), "utf8")) as Raw;

/** Every config in a folder, by its path in the engine's folder */
function configsIn(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === ".scratch" || entry.name === "node_modules" ? [] : configsIn(file);
        if (!entry.name.endsWith(".json")) return [];
        const name = path.relative(ENGINE, file);
        const value: unknown = read(name);
        return object(value) && Array.isArray(value.machines) && (object(value.setpoint) || Array.isArray(value.setpoints)) ? [name] : [];
    });
}

const SAMPLES = configsIn(CONFIG_SAMPLES);
const GAME_FIXTURES = configsIn(path.join(ENGINE, "tests", "game"));

/** What a schema makes of a stored build: its stated values and these defaults, the only ones that a stored build leaves to the schema */
function withDefaults(config: Raw): Raw {
    const inserters = (config.inserters as { source: Raw }[]).map(inserter => {
        const { source } = inserter;
        // a belt pickup that states neither a length nor a layout is at a straight belt, which exposes one tile
        return source.type === "belt" && source.pickup_layout === undefined ? { ...inserter, source: { pickup_length: 1, ...source } } : inserter;
    });
    // an infinity chest that states no filter supplies nothing
    const chests = (config.chests as Raw[] | undefined)?.map(chest => chest.type === "infinity-chest" ? { item_filter: [], ...chest } : chest);
    return { ...config, inserters, ...(chests && { chests }) };
}

/** An older bend's build with another belt pickup in its place */
function buildWithPickup(fields: object) {
    const build = olderBendBuild(OLDER_BENDS[0]);
    const [taking, ...others] = build.inserters;
    return { ...build, inserters: [{ ...taking, source: { type: "belt", id: 1, ...fields } }, ...others] };
}

describe.each([
    ["ConfigSchema", ConfigSchema],
    ["RepeatedUnitConfigSchema", RepeatedUnitConfigSchema],
])("%s with an older or damaged build", (_name, schema) => {
    const blueprint = fs.readFileSync(path.join(CONFIG_SAMPLES, "smelting/iron-plate/iron-plate-80-car-chest.scaffold"), "utf8").trim();
    const plain = buildWithPickup({ pickup_length: 1 });

    const parse = (build: object) => {
        const before = structuredClone(build);
        const result = schema.safeParse(build);
        expect(build, "the input after the parse").toEqual(before);
        return result;
    };
    const accepted = (build: object) => {
        const { data, error } = parse(build);
        expect(error?.issues, "the issues of a build to accept").toBeUndefined();
        return data!;
    };

    it("drops a pasted blueprint that cannot be read and keeps the build", () => {
        const config = accepted({ ...plain, pasted_build: { blueprint: "no blueprint" } });
        expect(config).not.toHaveProperty("pasted_build");
        expect(config).toMatchObject(plain);
    });

    it("keeps a pasted blueprint that can be read, with its known fields only", () => {
        const config = accepted({ ...plain, pasted_build: { blueprint, changed: true, label: "unknown" } });
        expect(config.pasted_build).toEqual({ blueprint, changed: true });
    });

    it("drops an entity number that is none and keeps a valid one", () => {
        const [taking, giving] = plain.inserters;
        const config = accepted({ ...plain, machines: [{ ...plain.machines[0], entity_number: 0 }],
            inserters: [{ ...taking, entity_number: 1.5 }, { ...giving, entity_number: 7 }] });
        expect(config.machines[0]).not.toHaveProperty("entity_number");
        expect(config.inserters[0]).not.toHaveProperty("entity_number");
        expect(config.inserters[1].entity_number).toBe(7);
    });

    it("gives a pickup with a layout and no length the length of the layout", () => {
        const config = accepted(buildWithPickup({ pickup_layout: "side-entrance" }));
        expect(config.inserters[0].source).toEqual({ type: "belt", id: 1, pickup_layout: "side-entrance", pickup_length: 0.5 });
    });

    it("gives an older pickup at a right bend its lane lines and capture version 4", () => {
        const config = accepted(olderBendBuild(OLDER_BENDS[0]));
        expect(config.inserters[0].source).toEqual({
            type: "belt", id: 1, near_lane: 1, pickup_length: 1, pickup_layout: "bend-right-upstream", pickup_lane_lines: [1, 2],
            pickup_capture: { status: "supported", model: "belt", model_version: 4, entity_type: "transport-belt", entity_name: "turbo-transport-belt" },
        });
    });

    const older_bend = olderBendBuild(OLDER_BENDS[0]).inserters[0].source;
    it.each([
        ["an older bend that prefers lane 2", { ...older_bend, near_lane: 2 }, "pickup_capture.model_version"],
        ["a pickup length of 2", { pickup_layout: "side-entrance", pickup_length: 2 }, "pickup_length"],
        ["an unknown pickup layout", { pickup_layout: "diagonal" }, "pickup_layout"],
    ])("still refuses %s", (_case, source, field) => {
        const issues = parse(buildWithPickup(source)).error?.issues ?? [];
        expect(issues.map(issue => issue.path.join("."))).toEqual([`inserters.0.source.${field}`]);
    });
});

describe("the stored builds", () => {
    it("are found in both folders", () => {
        expect(SAMPLES).toEqual(expect.arrayContaining(Object.values(config_paths).map(file => path.relative(ENGINE, file))));
        // one fixture of each folder of the game tests that holds some
        expect(GAME_FIXTURES).toEqual(expect.arrayContaining([
            path.normalize("tests/game/builds/fixtures/lpd-short-period/two-stage-short-clock.config.json"),
            path.normalize("tests/game/mechanics/belt-pickup/fixtures/same-item/config.json"),
        ]));
    });

    // each check reads the file again for what it states, so that a parse that changes its input cannot hide it
    describe.each([...SAMPLES, ...GAME_FIXTURES])("%s", file => {
        /** What the file states for the schema. The readers of a file check `format`, which the schema does not know (format.ts) */
        const stated = () => {
            const { format, ...config } = read(file);
            expect(format).toBe(CONFIG_FORMAT);
            return config;
        };

        /** A build of several setpoints: the list as `setpoint`, which the schema reads from its first entry and the copies */
        const listed = (config: Raw): { first: Raw; rows: Raw } | undefined => {
            if (!Array.isArray(config.setpoints)) return undefined;
            const { setpoints, copies, copy_offset, ...rows } = config;
            return { first: { ...rows, setpoint: { ...(setpoints[0] as Raw), copies, ...(copy_offset !== undefined && { copy_offset }) } }, rows };
        };

        it("keeps its stated values in ConfigSchema and gains only the known defaults", () => {
            const list = listed(stated());
            // the other setpoints become rates on the lanes of their belts, which the tests of setpoint-list.ts check
            if (list !== undefined) expect(ConfigSchema.parse(read(file))).toMatchObject(withDefaults(list.first));
            else expect(ConfigSchema.parse(read(file))).toStrictEqual(withDefaults(stated()));
        });

        it("keeps its stated values but output_belt in RepeatedUnitConfigSchema and gains only the known defaults", () => {
            // the rows of a pasted build come before its setpoints
            const { output_belt: _output_belt, ...kept } = listed(stated())?.rows ?? stated();
            expect(RepeatedUnitConfigSchema.parse(read(file))).toStrictEqual(withDefaults(kept));
        });

        it("needs no repair by a reader before the schema", () => {
            expect(normalizePickupCaptureConfig(withReadablePastedBuild(read(file)))).toEqual(read(file));
        });
    });
});
