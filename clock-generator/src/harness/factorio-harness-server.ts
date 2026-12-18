import { ChildProcess, spawn } from 'child_process';
import dgram from 'dgram';
import fs from 'fs/promises';
import net from 'net';
import os from 'os';
import path from 'path';
import { blueprintWithNamedClock } from './built-clock';
import { RconClient } from './rcon';
import { DEFAULT_FILL_CAP_TICKS, DEFAULT_FILL_WINDOW_TICKS, POLL_INTERVAL_MS, RCON_READY, RECORDER_MOD, REPOSITORY_ROOT, assertRecordableTicks, hasClockLock } from './factorio-harness-checks';
import type { HarnessOptions } from './factorio-harness-checks';
import { clockWindowCycleOf, clockWindowCycleTicks } from './factorio-harness-blueprint';

export async function exists(file: string): Promise<boolean> {
    return fs.access(file).then(() => true, () => false);
}




/** The executable of an install folder, or the path itself when it already is a file */
export async function resolveFactorioExecutable(factorio: string): Promise<string> {
    const stat = await fs.stat(factorio).catch(() => null);
    if (!stat) {
        throw new Error(`Factorio not found at ${factorio}`);
    }
    if (stat.isFile()) {
        return path.resolve(factorio);
    }
    const candidates = [
        ["bin", "x64", "factorio"],
        ["bin", "x64", "factorio.exe"],
        ["factorio.app", "Contents", "MacOS", "factorio"],
        ["Contents", "MacOS", "factorio"],
    ].map(parts => path.resolve(factorio, ...parts));
    for (const candidate of candidates) {
        if (await exists(candidate)) {
            return candidate;
        }
    }
    throw new Error(`No Factorio executable under ${factorio} (looked for ${candidates.join(", ")})`);
}




/** Game data sits beside MacOS inside an app bundle, or beside bin in a standalone install. */
export function factorioDataDir(executable: string): string {
    const executable_dir = path.dirname(executable);
    const app_bundle = path.basename(executable_dir) === "MacOS" && path.basename(path.dirname(executable_dir)) === "Contents";
    return app_bundle ? path.resolve(executable_dir, "..", "data") : path.resolve(executable_dir, "..", "..", "data");
}




async function freeTcpPort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const port = (server.address() as net.AddressInfo).port;
            server.close(() => resolve(port));
        });
    });
}




async function freeUdpPort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const socket = dgram.createSocket("udp4");
        socket.once("error", reject);
        socket.bind(0, () => {
            const port = socket.address().port;
            socket.close(() => resolve(port));
        });
    });
}




/**
 * A write-data folder of its own for the game: the save, the mods of this repository and the mods that ship with
 * the game. Nothing in the Factorio install or the player's own saves and mods is written to.
 */
/**
 * Where the scratch folders of a run are made: `TMPDIR` when it is set, else the user's cache folder. The system's temporary
 * folder is often kept in memory, and a run that is killed leaves its folder behind.
 */
export async function scratchRoot(): Promise<string> {
    const root = process.env.TMPDIR ?? path.join(os.homedir(), ".cache", "clock-generator");
    await fs.mkdir(root, { recursive: true });
    return root;
}




export async function prepareWorkDir(work_dir: string, executable: string, save: string): Promise<{ config: string; save: string; settings: string }> {
    const data_dir = factorioDataDir(executable);
    const mods_dir = path.join(work_dir, "mods");
    await fs.rm(mods_dir, { recursive: true, force: true });
    await fs.rm(path.join(work_dir, "script-output"), { recursive: true, force: true });
    await fs.mkdir(mods_dir, { recursive: true });
    await fs.mkdir(path.join(work_dir, "saves"), { recursive: true });

    const mods: string[] = [];
    for (const entry of await fs.readdir(data_dir, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== "core" && await exists(path.join(data_dir, entry.name, "info.json"))) {
            mods.push(entry.name);
        }
    }
    await fs.cp(path.join(REPOSITORY_ROOT, RECORDER_MOD), path.join(mods_dir, RECORDER_MOD), {
        recursive: true,
        filter: source => !source.endsWith(".zip"),
    });
    mods.push(RECORDER_MOD);
    await fs.writeFile(path.join(mods_dir, "mod-list.json"), JSON.stringify({ mods: mods.map(name => ({ name, enabled: true })) }, null, 2));

    const config = path.join(work_dir, "config.ini");
    await fs.writeFile(config, `[path]\nread-data=${data_dir}\nwrite-data=${work_dir}\n`);

    const settings = path.join(work_dir, "server-settings.json");
    await fs.writeFile(settings, JSON.stringify({
        name: "clock-generator-harness",
        description: "",
        tags: [],
        max_players: 0,
        visibility: { public: false, lan: false },
        username: "",
        password: "",
        token: "",
        game_password: "",
        require_user_verification: false,
        allow_commands: "true",
        autosave_interval: 0,
        autosave_slots: 1,
        // with nobody connected the server would never run a tick
        auto_pause: false,
        only_admins_can_pause_the_game: true,
        autosave_only_on_server: true,
        non_blocking_saving: false,
    }, null, 2));

    const save_copy = path.join(work_dir, "saves", path.basename(save));
    await fs.copyFile(save, save_copy);
    return { config, save: save_copy, settings };
}




/** Long bracket level that the text does not close, for passing JSON to Lua untouched */
export function luaLongString(text: string): string {
    let level = 1;
    while (text.includes(`]${"=".repeat(level)}]`)) {
        level++;
    }
    const equals = "=".repeat(level);
    return `[${equals}[${text}]${equals}]`;
}




export class FactorioServer {
    private output = "";
    private exited: { code: number | null; signal: string | null } | null = null;

    private constructor(private readonly child: ChildProcess, readonly rcon_port: number, readonly rcon_password: string, readonly game_port: number) {
        const collect = (chunk: Buffer) => { this.output += chunk.toString("utf-8"); };
        child.stdout?.on("data", collect);
        child.stderr?.on("data", collect);
        child.on("exit", (code, signal) => { this.exited = { code, signal }; });
    }

    static async start(executable: string, files: { config: string; save: string; settings: string }, mods_dir: string): Promise<FactorioServer> {
        const rcon_port = await freeTcpPort();
        const rcon_password = Math.random().toString(36).slice(2);
        const game_port = await freeUdpPort();
        const child = spawn(executable, [
            "--config", files.config,
            "--mod-directory", mods_dir,
            "--start-server", files.save,
            "--server-settings", files.settings,
            "--port", String(game_port),
            "--bind", "127.0.0.1",
            "--rcon-bind", `127.0.0.1:${rcon_port}`,
            "--rcon-password", rcon_password,
        ], { stdio: ["ignore", "pipe", "pipe"] });
        return new FactorioServer(child, rcon_port, rcon_password, game_port);
    }

    /** Throws with the end of the game's log once the game is gone */
    assertRunning(): void {
        if (this.exited) {
            throw new Error(`Factorio exited (code ${this.exited.code}, signal ${this.exited.signal}). End of its log:\n${this.logTail()}`);
        }
    }

    logTail(lines = 30): string {
        return this.output.trimEnd().split("\n").slice(-lines).join("\n");
    }

    async waitForRcon(deadline: number): Promise<RconClient> {
        while (!this.output.includes(RCON_READY)) {
            this.assertRunning();
            if (Date.now() > deadline) {
                throw new Error(`Factorio did not open its RCON port in time. End of its log:\n${this.logTail()}`);
            }
            await sleep(POLL_INTERVAL_MS);
        }
        return RconClient.connect(this.rcon_port, this.rcon_password);
    }

    async stop(): Promise<void> {
        if (this.exited) {
            return;
        }
        // nothing of the scratch save is worth keeping, so the game is not given the time to save it
        this.child.kill("SIGKILL");
        await new Promise<void>(resolve => this.child.once("exit", () => resolve()));
    }
}




/**
 * The game with graphics, joined to the server as a player so the run can be watched. It has a write-data folder and
 * a copy of the mods of its own, next to the server's.
 */
export async function startWatcher(executable: string, work_dir: string, game_port: number, debug: boolean): Promise<ChildProcess> {
    const data_dir = factorioDataDir(executable);
    const client_dir = path.join(work_dir, "watcher");
    await fs.rm(client_dir, { recursive: true, force: true });
    await fs.mkdir(client_dir, { recursive: true });
    await fs.cp(path.join(work_dir, "mods"), path.join(client_dir, "mods"), { recursive: true });
    const config = path.join(client_dir, "config.ini");
    // What a run is watched for: how fast the game runs, and which inserters and machines it wakes. The first line
    // looks like a comment and is the version of the config: the game resets a config without it, options and all.
    await fs.writeFile(config, `; version=13\n[path]\nread-data=${data_dir}\nwrite-data=${client_dir}\n`
        + (debug ? "[debug]\nshow-fps=always\nshow-wakeup-lists=always\n" : ""));
    await fs.writeFile(path.join(client_dir, "player-data.json"), JSON.stringify({ "service-username": "watcher" }));
    return spawn(executable, [
        "--config", config,
        "--mod-directory", path.join(client_dir, "mods"),
        "--mp-connect", `127.0.0.1:${game_port}`,
    ], { stdio: "ignore" });
}




export function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}




export function isRunning(child: ChildProcess): boolean {
    return child.exitCode === null && child.signalCode === null;
}




/** What a session starts its game with */
export type SessionOptions = Pick<HarnessOptions, "factorio" | "save" | "work_dir" | "watch" | "watch_debug" | "timeout_seconds" | "log">;



/** One build to record in the game of a session */
export type BuildOptions = Omit<HarnessOptions, "factorio" | "save" | "work_dir" | "watch" | "watch_debug">;




export function assertBuildOptions(options: BuildOptions): void {
    if (options.clock && !options.config) {
        throw new Error("A clock needs the config it was generated from, to find the inserters its combinators name");
    }
    if (options.copies !== undefined && (!(options.copies >= 1) || !options.clock)) {
        throw new Error("`copies` is how many copies of the config a generated clock is wired to, at least one copy: a whole number, or whole "
            + "copies and one part copy with the fraction of the config's copies: it needs a clock");
    }
    if (options.built_clock && (options.unclocked || (options.staged_start && !options.clock))) {
        throw new Error("A named clock of the build is kept or replaced: it cannot be asked for with an unclocked run, "
            + "and a staged start takes it only with a generated clock to replace it");
    }
    if (options.built_clock) {
        // the blueprint is checked against the clock named before anything is built
        blueprintWithNamedClock(options.blueprint, options.built_clock);
    }
    if (options.staged_start) {
        const order = options.staged_start.build_order;
        if (!options.config && (options.clock || !Array.isArray(order))) {
            throw new Error("A staged start needs the config, to tell which built inserter is which config id (unless the build order is a list and there is no clock)");
        }
        const phase = options.staged_start.clock_phase;
        if (phase !== undefined) {
            if (!options.clock || options.unclocked) {
                throw new Error("A staged start places its clock first only with a generated clock to place");
            }
            const window_cycle_ticks = clockWindowCycleOf(options.clock.schedule);
            if (!Number.isInteger(phase) || phase < 0 || phase > window_cycle_ticks) {
                throw new Error(`The phase the clock is placed first to is a value its main counter reads, a whole number from 0 to its window cycle of ${window_cycle_ticks} ticks, not ${phase}`);
            }
        }
        const fill = options.staged_start.backpressure;
        if (fill !== undefined) {
            if (!options.clock || options.unclocked) {
                throw new Error("A backpressure start holds the windowed inserters off with the lock of a generated clock: it needs a generated clock and no unclocked run");
            }
            if (phase !== undefined) {
                throw new Error("A backpressure start starts the clock at its first tick: it takes no clock_phase, as setting the lock off starts the clock over");
            }
            const window_ticks = fill.window_ticks ?? DEFAULT_FILL_WINDOW_TICKS;
            if (!Number.isInteger(window_ticks) || window_ticks <= 0) {
                throw new Error(`The window of the backpressure fill's steady test is a whole number of ticks above 0, not ${window_ticks}`);
            }
            const cap_ticks = fill.cap_ticks ?? DEFAULT_FILL_CAP_TICKS;
            if (!Number.isInteger(cap_ticks) || cap_ticks < 2 * window_ticks) {
                throw new Error(`The cap of the backpressure fill is a whole number of ticks of at least two windows (${2 * window_ticks}), not ${cap_ticks}`);
            }
            if (!hasClockLock(options.clock.blueprint)) {
                throw new Error("The generated clock has no Clock lock (a constant combinator that puts out the Lock signal): a backpressure start holds the windowed inserters off with it");
            }
        }
        // the recording runs for exactly the ticks asked for, from the placement tick
        assertRecordableTicks(options.ticks, null);
        return;
    }
    // the clock the recording is cut by: the one swapped in, or the one the build came with when it is kept
    const window_cycle_ticks = options.unclocked || options.record_at_once ? null
        : options.clock ? clockWindowCycleOf(options.clock.schedule) : options.built_clock?.window_cycle_ticks ?? clockWindowCycleTicks(options.blueprint);
    assertRecordableTicks(options.ticks, window_cycle_ticks);
}
