import fs from "node:fs";
import path from "node:path";
import {compressed} from "../../../committed-data.cjs";

/** A clock through a container, and the game test of tests/game/builds that records it */
export interface Case {
    name: string;
    file: string;
    /** The whole name of the test */
    test: string;
    job: string;
    clock_sha256: string;
    /** Whether the test can make its clock without a game, for a check before it (BELT_CLOCK_GENERATION_ONLY) */
    generates: boolean;
}

const wagon = (kind: string, clock_sha256: string): Case => ({name: `container-wagon-${kind}`, file: "container-clock.game.test.ts",
    test: `container clock: container-wagon-${kind}`, job: `containers-container-wagon-${kind}`, clock_sha256, generates: true});

export const CASES: Case[] = [
    wagon("normal", "d3dd0c6a299dc0823c2f32dc8b2e9bdadeab8fda38cb56e18147390a39a76d21"),
    wagon("legendary", "d3dd0c6a299dc0823c2f32dc8b2e9bdadeab8fda38cb56e18147390a39a76d21"),
    wagon("filtered", "430c6ae1b173465ed07aa59e6917c9e1360618a13dc4436f53d6bee40db3e794"),
    {name: "lithium-silo-selected-staged", file: "lithium-plate-80-silo-chest-clock.game.test.ts", test: "lithium silo clock: lithium-silo-selected-staged",
        job: "config-LITHIUM_PLATE_80_SILO_CHEST", clock_sha256: "54659686b2283fc8f6540628237968fe35c2b2a1d5ae7687b5752c5811b1fad0", generates: true},
    {name: "productivity-module-80-chest-chain", file: "missing-recordings-clock.game.test.ts",
        test: "productivity-module-80-chest-chain: config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN", job: "config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN",
        clock_sha256: "3453dc46826d79a36e77d7d57a2aab891b4826f862d6ab327e6eccc7f7f03f7e", generates: false},
];

export interface Played {item: Case; generated?: string; exit: number | null; said: string; directory: string}

const FILES = ["generated-clock.json", "opening.json", "summary.json", "verdict.json", "controls-entry.json", "schedule-inserters.json",
    "game/script-output/clock-speed.json", "recording.json"];

/** What a file holds, or why it cannot be read: a file that a stopped game cut off loses nothing but itself */
function read(file: string): unknown {
    if (!fs.existsSync(file)) return null;
    let text = "";
    try {
        text = fs.readFileSync(file, "utf8");
        return JSON.parse(text);
    } catch (error) {
        return {unreadable: String(error), bytes: text.length, end: text.slice(-300)};
    }
}

/**
 * The bytes the files of all cases may have together: what comes back in one piece may have 250,000, and the rest is for the files
 * beside them. The chain's recording is of its whole run, the others' of a minute, so it comes last and gets what the others left
 */
export const ROOM = 200_000;

type Files = Record<string, unknown>;
const without = (value: unknown, ...keys: string[]) => value === null || typeof value !== "object" ? value
    : {...Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key))), left_out: keys};

/** What goes when a case is too large, one after the other: first what each inserter and machine did in each tick, then each second of the run */
const SMALLER: ((files: Files) => Files)[] = [
    files => files,
    files => ({...files, "recording.json": without(files["recording.json"], "inserters", "machines", "drills", "clock", "config")}),
    files => {
        const speed = files["clock-speed.json"] as {protocol?: {series?: unknown}} | null;
        return speed?.protocol?.series ? {...files, "clock-speed.json": {...speed,
            protocol: {...without(speed.protocol, "trace") as object, series: without(speed.protocol.series, "seconds")}}} : files;
    },
    files => Object.fromEntries(Object.entries(files).map(([name, file]) => [name, file === null ? null : {unreadable: "too large"}])),
];

/** One file for each case, with whatever its game left (about 7 to 17 kB for a recording of a minute), in at most `room` bytes */
export function packed({item, directory, ...rest}: Played, room: number): [string, Uint8Array] {
    let files: Files = Object.fromEntries(FILES.map(file => [path.basename(file), read(path.join(directory, file))]));
    let bytes: Uint8Array = new Uint8Array();
    for (const smaller of SMALLER) {
        files = smaller(files);
        bytes = compressed(JSON.stringify({case: item.name, clock_sha256: item.clock_sha256, ...rest, files}));
        if (bytes.length <= room) break;
    }
    return [`${item.name}.json.zst`, bytes];
}
