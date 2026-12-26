import {spawn} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {expect, test} from "vitest";
import {CASES, packed, ROOM, type Case, type Played} from "./container-clocks";

const GENERATOR = path.resolve(__dirname, "../../../..");
/** The most one test may take, and the time after which no further one is started: the whole run has to end within its 75 minutes */
const ONE_TEST_MS = 600_000, LAST_START_MS = 2_100_000;

/** One game test of tests/game/builds by its name, in a process group of its own: how it ended and the end of what it said */
function gameTest(file: string, name: string, env: Record<string, string>): Promise<{exit: number | null; said: string}> {
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("VITEST") && !["NODE_ENV", "TEST"].includes(key)));
    return new Promise(resolve => {
        let said = "";
        const child = spawn("npx", ["--no-install", "vitest", "run", "--config", "vitest.game.config.ts", `tests/game/builds/${file}`, "-t", `${name}$`],
            {cwd: GENERATOR, env: {...inherited, ...env}, stdio: ["ignore", "pipe", "pipe"], detached: true});
        const timer = setTimeout(() => {
            said += "\nstopped: over its time";
            try { process.kill(-child.pid!, "SIGKILL"); } catch { /* it has just ended */ }
        }, ONE_TEST_MS);
        for (const stream of [child.stdout, child.stderr]) stream.on("data", data => {said = (said + String(data)).slice(-6000);});
        child.on("error", error => {clearTimeout(timer); resolve({exit: null, said: String(error)});});
        child.on("close", exit => {clearTimeout(timer); resolve({exit, said});});
    });
}

/** Plays a case once, when the clock is the expected one */
async function play(item: Case, scratch: string): Promise<Played> {
    const directory = path.join(scratch, "runs", item.name);
    // the entries in the controls files are of the clocks from before, so a run is not compared with them
    const env = {BELT_CLOCK_CALIBRATE: "1", BELT_CLOCK_GENERATION_DIR: path.join(scratch, "clocks"),
        BELT_SPEED_CAPTURE_DIR: path.join(scratch, "runs"), MISSING_RECORDINGS_CAPTURE_DIR: path.join(scratch, "runs")};
    let generated: string | undefined, said = "";
    try {
        if (item.generates) {
            const made = await gameTest(item.file, item.test, {...env, BELT_CLOCK_GENERATION_ONLY: "1", BELT_SPEED_CAPTURE_DIR: path.join(scratch, "generation")});
            said = made.said;
            generated = JSON.parse(fs.readFileSync(path.join(scratch, "clocks", `${item.name}.json`), "utf8")).clockSha256;
        } else {
            // this test itself compares the clock it makes with the record before it starts the game
            const job = JSON.parse(fs.readFileSync(path.join(GENERATOR, "record", `${item.job}.json`), "utf8"));
            generated = job.alternatives.find((it: {id: string}) => it.id === job.selected)?.clock_sha256;
        }
        if (generated !== item.clock_sha256) return {item, generated, exit: null, said: `another clock, no game\n${said}`, directory};
        return {item, generated, ...await gameTest(item.file, item.test, env), directory};
    } catch (error) {
        return {item, generated, exit: null, said: `${String(error)}\n${said}`, directory};
    }
}

/**
 * The clocks that the count of wakeups at containers selects, each played once by the game test that keeps its recording, with that
 * test's own protocol. The test records and does not judge: what a game left is kept in CLOCK_RUNS_CAPTURE_DIR right after it, also when
 * it failed.
 */
test("the clocks through containers, each with its losses", async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE, kept = process.env.CLOCK_RUNS_CAPTURE_DIR;
    context.skip(!factorio || !save || !fs.existsSync(save) || !kept, "Factorio harness is not configured");
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "clock-runs-")), started = Date.now();
    let room = ROOM;
    try {
        for (const item of CASES) {
            const played = Date.now() - started < LAST_START_MS ? await play(item, scratch)
                : {item, exit: null, said: "not started: no time left", directory: path.join(scratch, "runs", item.name)};
            // a failure here would lose the files of the other games too, so it only leaves its own out
            try {
                const [name, text] = packed(played, room);
                // written beside and moved, so that a part of a file never stands under a name that is collected
                const file = path.join(kept!, name);
                fs.writeFileSync(`${file}.part`, text);
                fs.renameSync(`${file}.part`, file);
                room -= text.length;
            } catch (error) {
                console.error(item.name, error);
            }
        }
        expect(fs.readdirSync(kept!).filter(name => name.endsWith(".json.zst")).length).toBeGreaterThan(0);
    } finally {
        try { fs.rmSync(scratch, {recursive: true, force: true, maxRetries: 5, retryDelay: 1000}); } catch (error) { console.error(error); }
    }
}, 3_600_000);
