import type { ChildProcess } from 'child_process';
import fs from 'fs/promises';
import path from 'path';
import type { Config } from '../config';
import { EntityId } from '../entities/entity-id';
import { blueprintWithNamedClock, recordingOfBuiltClock } from './built-clock';
import { parseRecording } from '../verification/recording';
import type { RconClient } from './rcon';
import { CacheEnvironment, RECORDING_CACHE_PROTOCOL, RecordingCacheKey, describedRecordingKey, recordingCacheDir, recordingCacheMode, restoreRecording, storeRecording } from './recording-cache';
import { DEFAULT_FILL_CAP_TICKS, DEFAULT_FILL_WINDOW_TICKS, FILL_CHECKS_FROM_TICKS, POLL_INTERVAL_MS, RECORDER_MOD, REPOSITORY_ROOT, assertBackpressureOpening, assertClockAttached, assertClockPriming, fillChecksFromTick, heldInChecks, listOf, machineFedBy, stagedBuildOrder } from './factorio-harness-checks';
import type { BackpressureMachine, BackpressureOpening, ClockReading, HarnessOptions, HarnessResult } from './factorio-harness-checks';
import { assertDrillsWireable, buildPartsMissingFromConfig, builtCopies, clockInserters, clockWindowCycleOf, drillResourceOf, firstStageJob, matchBuiltCopies, matchBuiltDrills, missingFromConfigMessage, scheduledDrillIds, scheduledInserterIds, stagedDrillPositions, trialBuildJob, withInserterTags } from './factorio-harness-blueprint';
import { FactorioServer, assertBuildOptions, exists, factorioDataDir, isRunning, luaLongString, prepareWorkDir, resolveFactorioExecutable, scratchRoot, sleep, startWatcher } from './factorio-harness-server';
import type { BuildOptions, SessionOptions } from './factorio-harness-server';

export { factorioDataDir } from './factorio-harness-server';
export type { BuildOptions } from './factorio-harness-server';

export { buildPartsMissingFromConfig, builtCopies, clockInserters, clockOfBlueprintString, clockWindowCycleTicks, drillResourceOf, firstStageJob, matchBuiltCopies, matchBuiltDrills, missingFromConfigMessage, partCopiesOf, scheduledDrillIds, scheduledInserterIds, stagedDrillPositions, trialBuildJob, withInserterTags } from './factorio-harness-blueprint';

export type { PartCopy } from './factorio-harness-blueprint';


export { FILL_CHECKS_FROM_TICKS, MAX_RECORDED_TICKS, assertBackpressureOpening, assertClockAttached, assertClockPriming, assertRecordableTicks, fillChecksFromTick, machineFedBy, recordedTicks, stagedBuildOrder } from './factorio-harness-checks';


export type { BackpressureFillOptions, BackpressureMachine, BackpressureOpening, ClockReading, GeneratedClock, HarnessOptions, HarnessResult, Seed, StagedInserter, StagedStartOptions } from './factorio-harness-checks';




/**
 * Unit number of the built inserter behind each config inserter id. The recorder numbers the build its own way,
 * so the build is matched to the config by structure, as a recording is.
 */
export function matchBuiltInserters(described: any, config: Config): Map<number, number> {
    return matchBuiltCopies(described, config)[0];
}




/**
 * A headless Factorio on a copy of the save that records builds one after another, each built in the place of the one
 * before it. The game runs on between them, so only the first build starts from the save as it is: a later one starts
 * at another tick, and with whatever the builds before it changed around them.
 */
export class HarnessSession {
    private rcon: RconClient | null = null;
    private watcher: ChildProcess | null = null;
    private has_build = false;

    private constructor(
        private readonly work_dir: string,
        /** The folder was given, not made for this session: it is left as it is */
        private readonly keeps_work_dir: boolean,
        private readonly server: FactorioServer,
        private readonly log: (message: string) => void,
    ) { }

    /** Starts the game and, to watch, opens it with graphics and waits for that to join */
    static async start(options: SessionOptions): Promise<HarnessSession> {
        const executable = await resolveFactorioExecutable(options.factorio);
        const work_dir = path.resolve(options.work_dir ?? await fs.mkdtemp(path.join(await scratchRoot(), "clock-generator-harness-")));
        await fs.mkdir(work_dir, { recursive: true });
        const files = await prepareWorkDir(work_dir, executable, options.save);
        const deadline = Date.now() + options.timeout_seconds * 1000;

        options.log(`Starting ${executable} with write data in ${work_dir}`);
        const server = await FactorioServer.start(executable, files, path.join(work_dir, "mods"));
        const session = new HarnessSession(work_dir, options.work_dir !== undefined, server, options.log);
        try {
            await session.connect(executable, deadline, options.watch ?? false, options.watch_debug ?? true);
        } catch (error) {
            await session.close(true);
            throw error;
        }
        return session;
    }

    private async connect(executable: string, deadline: number, watch: boolean, debug: boolean): Promise<void> {
        this.rcon = await this.server.waitForRcon(deadline);
        if (!watch) {
            return;
        }
        this.log("Opening the game to watch the run; waiting for it to join");
        const opened = this.watcher = await startWatcher(executable, this.work_dir, this.server.game_port, debug);
        for (;;) {
            this.server.assertRunning();
            if (!isRunning(opened)) {
                throw new Error(`The game opened to watch the run closed before it joined (code ${opened.exitCode}); its log is ${path.join(this.work_dir, "watcher", "factorio-current.log")}`);
            }
            if (Number(await this.command("/sc rcon.print(#game.connected_players)")) > 0) {
                break;
            }
            if (Date.now() > deadline) {
                throw new Error("Timed out waiting for the game opened to watch the run to join");
            }
            await sleep(POLL_INTERVAL_MS);
        }
        // Nobody is an admin on a server of its own. As one, whoever watches can set the game's speed, pause it and
        // open the editor. Alt mode is on for the recipes, and stays as they leave it after.
        await this.command("/sc for _, player in pairs(game.connected_players) do "
            + "player.admin = true player.game_view_settings.show_entity_info = true end");
    }

    private command(command: string): Promise<string> {
        return this.rcon!.command(command);
    }

    private async call(name: string, job?: unknown): Promise<any> {
        const argument = job === undefined ? "" : `, ${luaLongString(JSON.stringify(job))}`;
        const answer = await this.command(`/sc rcon.print(remote.call("${RECORDER_MOD}", "${name}"${argument}))`);
        try {
            return JSON.parse(answer);
        } catch {
            throw new Error(`${name} failed in game: ${answer.trim() || "no answer"}`);
        }
    }

    private async waitFor(what: string, deadline: number, done: (status: any) => boolean): Promise<any> {
        for (;;) {
            this.server.assertRunning();
            const status = await this.call("harness_status");
            if (done(status)) {
                return status;
            }
            if (Date.now() > deadline) {
                throw new Error(`Timed out waiting for ${what}; last status ${JSON.stringify(status)}`);
            }
            await sleep(POLL_INTERVAL_MS);
        }
    }

    /** Whether the game opened to watch is still open */
    get watched(): boolean {
        return this.watcher !== null && isRunning(this.watcher);
    }

    /** Native PNG captured by this session's graphical client, with no GUI. Headless Factorio cannot render it. */
    async takeScreenshot(options: {
        path: string; surface: string; position: { x: number; y: number };
        resolution: { x: number; y: number }; zoom: number; timeout_seconds?: number;
    }): Promise<string> {
        if (!this.watched) throw new Error("Screenshots need a graphical client: start the session with watch: true");
        if (path.basename(options.path) !== options.path || !options.path.endsWith(".png")) {
            throw new Error("Screenshot path must be a PNG filename without directories");
        }
        const file = path.join(this.work_dir, "watcher", "script-output", options.path);
        await fs.rm(file, { force: true });
        const { timeout_seconds = 60, ...request } = options;
        const params = { ...request, show_gui: false, show_entity_info: true, anti_alias: true,
            hide_clouds: true, hide_fog: true, daytime: 0, force_render: true };
        await this.command(`/sc game.take_screenshot(helpers.json_to_table(${luaLongString(JSON.stringify(params))}))`);
        const deadline = Date.now() + timeout_seconds * 1000;
        for (;;) {
            this.server.assertRunning();
            if (!this.watched) throw new Error("Graphical client closed before writing the screenshot");
            const png = await fs.readFile(file).catch((error: NodeJS.ErrnoException) => {
                if (error.code !== "ENOENT") throw error;
                return null;
            });
            // Factorio writes asynchronously. Wait for PNG's terminal chunk, not just a newly created file.
            if (png && png.length >= 12 && png.subarray(-8, -4).toString("ascii") === "IEND") return file;
            if (Date.now() > deadline) throw new Error(`Timed out waiting for native screenshot ${file}`);
            await sleep(POLL_INTERVAL_MS);
        }
    }

    /** What the game is asked to build for a run that is not staged */
    private buildJob(options: BuildOptions) {
        const replaces_clock = options.clock !== undefined || options.unclocked;
        return {
            blueprint: options.built_clock ? blueprintWithNamedClock(options.blueprint, options.built_clock) : options.blueprint,
            surface: options.surface,
            position: options.position,
            clock: replaces_clock ? "remove" : "keep",
            // a clock built by hand gates its inserters with a condition that holds only while its signal is on the wire
            free_warmup: options.built_clock !== undefined && options.clock !== undefined,
            warmup_ticks: options.warmup_ticks,
            speed: options.game_speed,
            drill_resource: drillResourceOf(options),
        };
    }

    /** What the game is asked to build for the trial build of a staged start, which tells which built inserter is which */
    private trialJob(options: BuildOptions) {
        return trialBuildJob(options);
    }

    /**
     * Builds what a run builds before it describes the build to match the config to it (the trial build of a staged start, else
     * the build after its warm-up) and returns that description, with nothing seeded, wired or recorded. The recording cache keys
     * a recording on it (see describedRecordingKey).
     */
    async describeBuild(options: BuildOptions): Promise<Record<string, unknown>> {
        assertBuildOptions(options);
        const deadline = Date.now() + options.timeout_seconds * 1000;
        if (this.has_build) {
            await this.call("harness_clear");
        }
        this.has_build = true;
        const build = await this.call("harness_build", options.staged_start ? this.trialJob(options) : this.buildJob(options));
        const not_built = Object.values<string>(build.failed);
        if (not_built.length > 0) {
            throw new Error(`Could not build ${not_built.length} of the blueprint's entities: ${Array.from(new Set(not_built)).join(", ")}`);
        }
        await this.waitFor("the warm-up", deadline, status => status.ready);
        return await this.call("harness_describe");
    }

    /**
     * Builds the blueprint, in the place of the build this session recorded before, optionally swaps its clock, seeds
     * it, records it with the recorder mod and writes the recording to options.out.
     */
    async record(options: BuildOptions): Promise<HarnessResult> {
        assertBuildOptions(options);
        const deadline = Date.now() + options.timeout_seconds * 1000;
        if (options.staged_start) {
            return this.recordStaged(options, deadline);
        }
        if (this.has_build) {
            const cleared = await this.call("harness_clear");
            options.log(`Removed the ${cleared.removed} entities of the build before`);
        }
        this.has_build = true;

        const replaces_clock = options.clock !== undefined || options.unclocked;
        const build = await this.call("harness_build", this.buildJob(options));
        const not_built = Object.values<string>(build.failed);
        if (not_built.length > 0) {
            throw new Error(`Could not build ${not_built.length} of the blueprint's entities: ${Array.from(new Set(not_built)).join(", ")}`);
        }
        options.log(`Built ${build.built} entities on ${build.surface}`
            + (replaces_clock ? `, removed ${build.removed_clock_combinators} clock combinators that held ${build.clocked_inserters} inserters` : ""));
        if (this.watched) {
            // A spectator has no character to walk into the build, and looks at its middle. Whoever has opened the
            // editor since keeps it, and whoever was made a spectator before keeps their zoom.
            const x = (build.area.left_top.x + build.area.right_bottom.x) / 2;
            const y = (build.area.left_top.y + build.area.right_bottom.y) / 2;
            await this.command(`/sc for _, player in pairs(game.connected_players) do `
                + `if player.controller_type ~= defines.controllers.spectator and player.controller_type ~= defines.controllers.editor then `
                + `player.set_controller{type = defines.controllers.spectator} player.zoom = 0.75 end `
                + `player.teleport({${x}, ${y}}, "${build.surface}") end`);
        }
        await this.waitFor("the warm-up", deadline, status => status.ready);

        let clock: { blueprint: string; inserters: Record<string, number | number[]>; drills?: Record<string, number | number[]> } | undefined;
        if (options.clock && options.config) {
            const described = await this.call("harness_describe");
            const { inserters: copies, part } = builtCopies(described, options.config, options.copies);
            const scheduled = scheduledInserterIds(options.clock.schedule);
            // a part copy holds some of the config's inserters: the clock is wired to those of them it names
            const ofCopy = (copy: number) => part !== null && copy === part.index ? scheduled.filter(id => part.ids.has(EntityId.forInserter(id).id)) : scheduled;
            const missing = copies.flatMap((unit_numbers, copy) => ofCopy(copy).filter(id => !unit_numbers.has(id)).map(id => ({ id, copy })));
            if (missing.length > 0) {
                throw new Error(`The clock names inserters ${Array.from(new Set(missing.map(it => it.id))).join(", ")} of the config, which match no inserter of the build`
                    + `${copies.length > 1 ? ` in copy ${Array.from(new Set(missing.map(it => it.copy + 1))).join(", ")} of ${copies.length}` : ""}. `
                    + "Belt inserters are matched by what lies on their belt, so a longer warm-up may help.");
            }
            if (copies.length > 1) {
                options.log(`The build holds the config ${options.copies} times: the clock is wired to each copy${part !== null ? ", and to the part copy's inserters" : ""}`);
            }
            const not_in_config = buildPartsMissingFromConfig(described, options.config, options.copies);
            if (not_in_config.length > 0) {
                throw new Error(missingFromConfigMessage(not_in_config));
            }
            assertDrillsWireable(options.clock, options.config);
            const scheduled_drills = scheduledDrillIds(options.clock.blueprint);
            const drill_copies = matchBuiltDrills(described, options.config, options.copies);
            const missing_drills = drill_copies.flatMap(unit_numbers => scheduled_drills.filter(id => !unit_numbers.has(id)));
            if (missing_drills.length > 0) {
                throw new Error(`The clock names drills ${Array.from(new Set(missing_drills)).join(", ")} of the config, which match no drill of the build`);
            }
            clock = { blueprint: withInserterTags(options.clock), inserters: clockInserters(copies), drills: clockInserters(drill_copies) };
        }

        const start = await this.call("harness_start", {
            clock,
            unclocked: options.unclocked,
            seed: options.seed,
            lua: options.lua,
            settle_ticks: options.settle_ticks,
            record: { ticks: options.ticks, at_once: options.record_at_once },
        });
        if (start.clock) {
            options.log(`Wired the clock to ${Object.values(start.clock.wired).length} inserters`
                + (Object.values(start.clock.wired_drills ?? {}).length > 0 ? ` and ${Object.values(start.clock.wired_drills).length} drill` : ""));
        }
        for (const seeded of Object.values<any>(start.seeds)) {
            options.log(`Seeded ${seeded.inserted} ${seeded.item} into ${seeded.entities} entities`);
        }
        options.log(`Recording from tick ${start.tick}`);

        const finished = await this.waitFor("the recording", deadline, status => !status.settling && !status.active);
        if (!finished.last_recording) {
            throw new Error(`The recorder stopped without writing a recording. End of the game's log:\n${this.server.logTail()}`);
        }
        const written = path.join(this.work_dir, "script-output", finished.last_recording.filename);
        const text = JSON.parse(await fs.readFile(written, "utf-8"));
        // the clock the build came with is kept: the recording says what it is, as it is read and kept with it
        const kept_clock = options.built_clock !== undefined && !replaces_clock && !options.record_at_once;
        const file = kept_clock ? recordingOfBuiltClock(text, options.built_clock!) : text;
        const recording = parseRecording(file);
        const recording_path = path.resolve(options.out);
        await fs.mkdir(path.dirname(recording_path), { recursive: true });
        if (kept_clock) {
            await fs.writeFile(recording_path, JSON.stringify(file));
        } else {
            await fs.copyFile(written, recording_path);
        }
        options.log(`Recorded ${recording.sample_count} ticks (${recording.stop_reason})`);
        return { recording_path, recording, build, start };
    }

    /**
     * The staged start (StagedStartOptions). A trial build of the whole blueprint tells which built inserter is which config
     * inserter (by structure, as the clock is wired) and where it stands; it is removed, and the build is made again without the
     * inserters of the cell and run until its belts are saturated; then the inserters are built in the order asked for, the clock
     * is wired and the recording starts, all in the tick the game is paused in.
     */
    private async recordStaged(options: BuildOptions, deadline: number): Promise<HarnessResult> {
        const staged = options.staged_start!;
        if (this.has_build) {
            const cleared = await this.call("harness_clear");
            options.log(`Removed the ${cleared.removed} entities of the build before`);
        }
        this.has_build = true;

        // trial build: which inserter is which
        let order: { x: number; y: number; config_id: number; copy?: number }[] = [];
        let drill_positions: Record<string, { x: number; y: number }[]> | undefined;
        let position = options.position;
        if (options.config) {
            const trial = await this.call("harness_build", this.trialJob(options));
            await this.waitFor("the trial build", deadline, status => status.ready);
            const described = await this.call("harness_describe");
            // one copy unless the test names the copies, which are then matched as a clock of copies is wired (see matchCopies)
            const copies = matchBuiltCopies(described, options.config, options.copies);
            const stands_at = new Map<number, { x: number; y: number }>(described.movers.inserters.map((it: any) => [it.unit_number, it.position]));
            const known = copies.map(unit_numbers => new Map(Array.from(unit_numbers).flatMap(([config_id, unit_number]) => {
                const at = stands_at.get(unit_number);
                return at === undefined ? [] : [[config_id, { x: at.x - trial.origin.x, y: at.y - trial.origin.y }] as const];
            })));
            order = stagedBuildOrder(known, staged.build_order);
            if (options.clock) {
                const missing = copies.flatMap((unit_numbers, copy) => scheduledInserterIds(options.clock!.schedule).filter(id => !unit_numbers.has(id)).map(id => ({ id, copy })));
                if (missing.length > 0) {
                    throw new Error(`The clock names inserters ${Array.from(new Set(missing.map(it => it.id))).join(", ")} of the config, which match no inserter of the build`
                        + `${copies.length > 1 ? ` in copy ${Array.from(new Set(missing.map(it => it.copy + 1))).join(", ")} of ${copies.length}` : ""}`);
                }
                const not_in_config = buildPartsMissingFromConfig(described, options.config, options.copies);
                if (not_in_config.length > 0) {
                    throw new Error(missingFromConfigMessage(not_in_config));
                }
                assertDrillsWireable(options.clock, options.config);
                const scheduled_drills = scheduledDrillIds(options.clock.blueprint);
                if (scheduled_drills.length > 0) {
                    drill_positions = stagedDrillPositions(described, options.config, scheduled_drills, trial.origin, options.copies);
                }
            }
            position = trial.origin;
            const cleared = await this.call("harness_clear");
            options.log(`Trial build matched ${copies.map(it => it.size).join(" + ")} config inserters`
                + `${copies.length > 1 ? ` in ${copies.length} copies` : ""} and was removed again (${cleared.removed} entities)`);
        }

        // first stage: everything but the inserters of the cell, until the belts are saturated
        const build = await this.call("harness_build", firstStageJob(options, position, drill_positions));
        const not_built = Object.values<string>(build.failed);
        if (not_built.length > 0) {
            throw new Error(`Could not build ${not_built.length} of the blueprint's entities: ${Array.from(new Set(not_built)).join(", ")}`);
        }
        options.log(`Built ${build.built} entities on ${build.surface} and left ${build.staged.cell_inserters} inserters of the cell for later; ${build.staged.lanes} belt lanes under their pickups to saturate`);
        const saturated = await this.waitFor("the belts to saturate", deadline, status => {
            if (status.staged?.failed) {
                throw new Error(`The belts did not saturate: ${status.staged.failed}. Lanes: ${JSON.stringify(status.staged.lanes)}`);
            }
            return status.ready;
        });
        for (const lane of Object.values<any>(saturated.staged.lanes ?? {})) {
            options.log(`Lane ${lane.lane} of the belt at (${lane.x}, ${lane.y}) (unit ${lane.belt}): ${lane.in_use ? `full from tick ${lane.full_since}` : "carries nothing"}`);
        }
        options.log(`The belts are saturated at tick ${saturated.staged.saturated_tick} (${saturated.staged.saturated_tick - saturated.staged.started_tick} ticks after the build)`);

        // with the clock placed first: the clock alone, read after every tick until its counter reads the phase asked for
        let priming: { target: number; placed: any; trace: ClockReading[] } | undefined;
        if (staged.clock_phase !== undefined) {
            const window_cycle_ticks = clockWindowCycleOf(options.clock!.schedule);
            const placed = await this.call("harness_place_clock", { clock: { blueprint: withInserterTags(options.clock!) } });
            options.log(`Placed the clock at tick ${placed.tick} with the ${placed.cell_ghosts} inserters of the cell not built; its counter reads ${placed.counter}`);
            const trace: ClockReading[] = [{ tick: placed.tick, counter: placed.counter }];
            while (trace[trace.length - 1].counter !== staged.clock_phase && trace.length <= 2 * window_cycle_ticks + 3) {
                await this.call("harness_advance", { ticks: 1 });
                const status = await this.waitFor("one tick of the clock placed first", deadline, it => it.ready);
                trace.push({ tick: status.tick, counter: status.clock.counter });
            }
            assertClockPriming(trace, staged.clock_phase, window_cycle_ticks);
            options.log(`The counter reads ${staged.clock_phase} at tick ${trace[trace.length - 1].tick}, ${trace.length - 1} ticks after the clock was placed`);
            priming = { target: staged.clock_phase, placed, trace };
        }

        // second stage: the inserters of the cell and the clock, in one tick
        let clock: { blueprint: string; inserters: Record<string, number>; drill_positions?: Record<string, { x: number; y: number }[]> } | { primed: true; drill_positions?: Record<string, { x: number; y: number }[]> } | undefined;
        if (priming) {
            clock = { primed: true, ...(drill_positions && { drill_positions }) };
        } else if (options.clock) {
            clock = { blueprint: withInserterTags(options.clock), inserters: {}, ...(drill_positions && { drill_positions }) };
        }
        const start = await this.call("harness_start", {
            clock,
            unclocked: options.unclocked,
            seed: options.seed,
            lua: options.lua,
            settle_ticks: options.settle_ticks,
            staged: {
                order, loop_seed: staged.loop_seed, copies: options.copies,
                ...(staged.backpressure && { backpressure: {
                    window_ticks: staged.backpressure.window_ticks ?? DEFAULT_FILL_WINDOW_TICKS,
                    cap_ticks: staged.backpressure.cap_ticks ?? DEFAULT_FILL_CAP_TICKS,
                    checks_from_ticks: FILL_CHECKS_FROM_TICKS,
                } }),
            },
            record: { ticks: options.ticks },
        });
        if (priming) {
            assertClockAttached(priming, start.staged.clock_attach);
            start.staged.clock_priming = { target: priming.target, placed: priming.placed, trace: priming.trace };
        }
        if (options.copies !== undefined && options.clock) {
            const wired: { inserter: number }[] = Object.values(start.clock?.wired ?? {});
            const short = scheduledInserterIds(options.clock.schedule).filter(id => wired.filter(it => it.inserter === id).length !== options.copies);
            if (short.length > 0) {
                throw new Error(`The clock is wired to inserters ${short.join(", ")} of the config not once in each of the ${options.copies} copies`);
            }
        }
        for (const placed of Object.values<{ unit_number: number; config_id?: number; x: number; y: number; tick: number }>(start.staged.placed ?? {})) {
            options.log(`Built inserter ${placed.config_id !== undefined ? `of config id ${placed.config_id}` : "not in the config"} at (${placed.x}, ${placed.y}) of the blueprint: unit_number ${placed.unit_number}, tick ${placed.tick}`);
        }
        if (start.clock) {
            options.log(`Wired the clock to ${Object.values(start.clock.wired).length} inserters`
                + (Object.values(start.clock.wired_drills ?? {}).length > 0 ? ` and ${Object.values(start.clock.wired_drills).length} drill` : "")
                + ` in tick ${start.staged.tick}`);
        }
        if (staged.backpressure) {
            const opening = await this.backpressureFill(start, deadline, options.log);
            start.staged.backpressure = opening;
            start.loop_seeds = opening.loop_seeds;
            start.seeds = opening.seeds;
            start.tick = opening.tick;
        }
        for (const seeded of Object.values<{ unit_number: number; item: string; inserted: number }>(start.loop_seeds ?? {})) {
            options.log(`Seeded ${seeded.inserted} ${seeded.item} into the machine with unit number ${seeded.unit_number} (a loop)`);
        }
        options.log(`Recording from tick ${start.tick}`);

        const finished = await this.waitFor("the recording", deadline, status => !status.settling && !status.active);
        if (!finished.last_recording) {
            throw new Error(`The recorder stopped without writing a recording. End of the game's log:\n${this.server.logTail()}`);
        }
        if (staged.backpressure) {
            const after = listOf<number>(finished.fill?.counter_after);
            start.staged.backpressure.counter_after = after;
            options.log(`The main counter of the clock read ${start.staged.backpressure.counter} in the tick the lock was set off, then ${after.join(", ")}`);
        }
        const written = path.join(this.work_dir, "script-output", finished.last_recording.filename);
        const recording = parseRecording(JSON.parse(await fs.readFile(written, "utf-8")));
        const recording_path = path.resolve(options.out);
        await fs.mkdir(path.dirname(recording_path), { recursive: true });
        await fs.copyFile(written, recording_path);
        options.log(`Recorded ${recording.sample_count} ticks (${recording.stop_reason})`);
        return { recording_path, recording, build: { ...build, saturation: saturated.staged }, start };
    }

    /**
     * The fill of a backpressure start, from the tick its inserters were built and its clock wired with the lock on until the game
     * set the lock off: logs every window of the steady test and the build at the opening, and throws when it did not open as the
     * start asks (assertBackpressureOpening)
     */
    private async backpressureFill(start: any, deadline: number, log: (message: string) => void): Promise<BackpressureOpening & Record<string, any>> {
        log(`The clock is wired with its Clock lock (unit ${start.fill.lock_unit}) on in tick ${start.fill.started_tick}: `
            + `${start.fill.windowed} windowed inserters held off, ${start.fill.unclocked} inserters of the cell with no window run; `
            + `steady test over windows of ${start.fill.window_ticks} ticks, cap ${start.fill.cap_ticks} ticks`);
        const filled = await this.waitFor("the backpressure fill", deadline, status => status.fill !== undefined && status.fill.phase !== "filling");
        const opening: BackpressureOpening & Record<string, any> = filled.fill.opening;
        const machines = listOf(opening.machines);
        for (const machine of machines) {
            const by = machineFedBy(machine);
            const fed_by = by === "none" ? "no inserter or drill drops into it" : by === "windowed" ? "only windowed inserters or drills drop into it" : "an inserter or a drill with no window drops into it";
            log(`Machine ${machine.name} (unit ${machine.unit_number}, ${machine.recipe ?? "no recipe"}; ${fed_by}): `
                + `made ${listOf(machine.windows).join(", ")} in the windows of the fill; at the opening ${machine.input} in, ${machine.output} out, ${machine.products_finished} made`);
        }
        for (const inserter of listOf(opening.inserters)) {
            log(`Inserter unit ${inserter.unit_number} (config id ${inserter.config_id ?? "none"}): ${inserter.windowed ? "windowed" : "no window"}, `
                + `holds ${inserter.held} at the opening, `
                + (inserter.last_held_tick === undefined ? "held nothing in the fill"
                    : `held items in the fill from tick ${inserter.first_held_tick} to ${inserter.last_held_tick}`
                    + (heldInChecks(inserter, opening.started_tick) ? "" : ` (before tick ${fillChecksFromTick(opening.started_tick)}, where the checks start)`)));
        }
        const fed = (by: string) => machines.filter(machine => machineFedBy(machine) === by);
        const holding = (list: BackpressureMachine[]) => list.filter(machine => machine.input > 0 || machine.output > 0).length;
        log(`The lock was set off in tick ${opening.tick}, ${opening.tick - opening.started_tick} ticks after the inserters were built, `
            + (opening.ended === "steady" ? "with the part no clock holds steady" : `at the cap: the part no clock holds was not steady`)
            + `. Machines an inserter or drill with no window fills: ${fed("unclocked").length}, ${holding(fed("unclocked"))} hold items; `
            + `machines only windowed inserters or drills fill: ${fed("windowed").length}, ${holding(fed("windowed"))} hold items; machines no inserter or drill fills: ${fed("none").length}`);
        assertBackpressureOpening(opening);
        return opening;
    }

    /** Lets the build run on, at this speed when one is given, until the window of the game opened to watch is closed; returns at once when none is open */
    async runUntilWatcherCloses(game_speed?: number): Promise<void> {
        const opened = this.watcher;
        if (!opened || !isRunning(opened)) {
            return;
        }
        const closed = new Promise<void>(resolve => opened.once("exit", () => resolve()));
        this.log("The build keeps running: close the game's window to finish");
        await this.command(`/sc ${game_speed === undefined ? "" : `game.speed = ${game_speed} `}game.tick_paused = false`);
        await closed;
    }

    /** Ends the game, and the one opened to watch it. The write data of a failed session is kept, for the game's log */
    async close(failed = false): Promise<void> {
        this.rcon?.close();
        const opened = this.watcher;
        // it writes to its folder on its way out, which would bring a folder removed under it back
        const closed = opened && isRunning(opened) ? new Promise<void>(resolve => opened.once("exit", () => resolve())) : null;
        opened?.kill();
        await this.server.stop();
        await closed;
        if (this.keeps_work_dir) {
            return;
        }
        if (failed) {
            this.log(`Kept ${this.work_dir} (factorio-current.log is in it)`);
        } else {
            await fs.rm(this.work_dir, { recursive: true, force: true });
        }
    }
}




/** The source files of the harness that decide what the game is given and what is kept of its answers (src, or dist once built) */
const HOST_SOURCES = [
    "harness/factorio-harness", "harness/rcon", "harness/built-clock", "harness/recording-cache",
    "blueprints/serde", "verification/entity-copies", "verification/entity-matching",
];




async function hostSources(): Promise<string[]> {
    return Promise.all(HOST_SOURCES.map(async name => {
        for (const extension of [".ts", ".js"]) {
            const file = path.resolve(__dirname, "..", name + extension);
            if (await exists(file)) {
                return file;
            }
        }
        throw new Error(`The source of ${name} was not found`);
    }));
}




/** What the game and the harness are made of, for the key of a recording */
export async function cacheEnvironmentOf(factorio: string, save: string): Promise<CacheEnvironment> {
    const executable = await resolveFactorioExecutable(factorio);
    return {
        protocol: RECORDING_CACHE_PROTOCOL,
        executable,
        data_dir: factorioDataDir(executable),
        save: path.resolve(save),
        mods: { [RECORDER_MOD]: path.join(REPOSITORY_ROOT, RECORDER_MOD) },
        // the Lua in the recorder's `scripts/describe/` turns what the game holds into the description of a build: a recording is
        // keyed on what it made of the build, not on its files, which are left out of the recorder's own (see describedRecordingKey)
        transforms: { describe: path.join(REPOSITORY_ROOT, RECORDER_MOD, "scripts", "describe") },
        host_sources: await hostSources(),
    };
}




/** Appends one line about what the store did to the file named by CLOCK_RECORDING_CACHE_LOG, when it is set */
async function noteCache(event: string, detail: Record<string, unknown>): Promise<void> {
    const file = process.env.CLOCK_RECORDING_CACHE_LOG;
    if (file) {
        await fs.appendFile(file, JSON.stringify({ time: new Date().toISOString(), event, ...detail }) + "\n").catch(() => { });
    }
}




/** A recording through the store: read back when the game already made it, else made by `run` and kept */
interface CachedRecording {
    result: HarnessResult;
    /** The key the recording is stored under; null when the run was not through the store, and no key could be made */
    key: string | null;
    /** Whether the game was left alone */
    hit: boolean;
}




/**
 * Looks the recording up under the key of everything the game is given. A hit returns what the game made, with its recording
 * written to `out` and the files it left in script-output restored, and the game is not started. A miss, or a run that is
 * not through the store (cache: false, a watched run, CLOCK_RECORDING_CACHE=off, or anything that cannot be told for a key)
 * calls `run`, which starts the game; its result is kept unless the store is off. Errors of `run` are never kept.
 * `history` is the keys of the recordings made before this one in the same game; null when it cannot be told.
 * `describe` builds the build in a game of its own and describes it: the key holds what the Lua that describes it made of the build, asked
 * of the game only when the files of `scripts/describe/`, the game, the save or the options are not those a description was kept for.
 */
async function recordThroughCache(
    options: HarnessOptions, history: string[] | null, run: (log: (message: string) => void) => Promise<HarnessResult>,
    describe: () => Promise<Record<string, unknown>>,
): Promise<CachedRecording> {
    const mode = recordingCacheMode();
    const out = path.basename(options.out);
    if (options.cache === false || options.watch || mode === "off") {
        await noteCache("uncached", { out, why: options.cache === false ? "cache: false" : options.watch ? "watched" : "CLOCK_RECORDING_CACHE=off" });
        return { result: await run(options.log), key: null, hit: false };
    }
    let key: RecordingCacheKey | null = null;
    if (history !== null) {
        try {
            key = await describedRecordingKey(options, await cacheEnvironmentOf(options.factorio, options.save), history, recordingCacheDir(), mode === "refresh", describe);
        } catch (error) {
            const why = error instanceof Error ? error.message : String(error);
            options.log(`Recording cache: not used, ${why}`);
            await noteCache("uncached", { out, why });
        }
    }
    if (key === null) {
        return { result: await run(options.log), key: null, hit: false };
    }
    const store = recordingCacheDir();
    if (mode === "on") {
        const stored = await restoreRecording(store, key.key, options);
        if (stored) {
            await noteCache("hit", { out, key: key.key });
            return { result: stored, key: key.key, hit: true };
        }
    }
    await noteCache("miss", { out, key: key.key, mode });
    const logs: string[] = [];
    const result = await run(message => { logs.push(message); options.log(message); });
    try {
        await storeRecording(store, key, options, result, logs);
        await noteCache("stored", { out, key: key.key });
    } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        options.log(`Recording cache: not stored, ${why}`);
        await noteCache("not stored", { out, key: key.key, why });
    }
    return { result, key: key.key, hit: false };
}




/**
 * Runs Factorio headless on a copy of the save, builds the blueprint, optionally swaps its clock, seeds it,
 * records it with the recorder mod and writes the recording to options.out: a session of one build. Through the store of
 * recordings (see recordThroughCache): a recording the game already made for the same inputs is read back without a game.
 */
export async function recordInFactorio(options: HarnessOptions): Promise<HarnessResult> {
    assertBuildOptions(options);
    return (await recordThroughCache(options, [], async log => {
        const logged = { ...options, log };
        const session = await HarnessSession.start(logged);
        let failed = true;
        try {
            const result = await session.record(logged);
            if (options.watch) {
                await session.runUntilWatcherCloses(options.game_speed);
            }
            failed = false;
            return result;
        } finally {
            await session.close(failed);
        }
    }, async () => {
        const quiet = { ...options, work_dir: undefined, watch: false, log: () => { } };
        const session = await HarnessSession.start(quiet);
        try {
            return await session.describeBuild(quiet);
        } finally {
            await session.close(false);
        }
    })).result;
}




/**
 * A game for a run of builds, one after the other in the same game, started when one of them has to be made and not before:
 * a build whose recording the store holds is answered from it. What a build leaves behind is what the next is built on, so a
 * recording is stored under the keys of the builds before it too; when one has to be made after others were read back, the
 * game is started and those are made again first (their results thrown away), so it is made in the game its key says.
 */
export class CachedHarnessSession {
    private session: HarnessSession | null = null;
    private answered: { options: BuildOptions; key: string | null }[] = [];
    /** How many of `answered` the game has made */
    private played = 0;
    private replay_dir: string | null = null;

    constructor(private readonly started_with: SessionOptions) { }

    async record(options: BuildOptions): Promise<HarnessResult> {
        assertBuildOptions(options);
        const history = this.answered.every(it => it.key !== null) ? this.answered.map(it => it.key!) : null;
        const full: HarnessOptions = { ...options, ...this.started_with, timeout_seconds: options.timeout_seconds, log: options.log };
        const { result, key, hit } = await recordThroughCache(full, history, async log => {
            const session = await this.started();
            await this.replayAnswered(session);
            return session.record({ ...options, log });
        }, async () => {
            // a game of its own, where the builds before this one were made, so the description is of the build the run makes
            const quiet = { ...this.started_with, work_dir: undefined, watch: false, log: () => { } };
            const session = await HarnessSession.start(quiet);
            try {
                for (const [index, before] of this.answered.entries()) {
                    this.replay_dir ??= await fs.mkdtemp(path.join(await scratchRoot(), "clock-generator-replay-"));
                    await session.record({ ...before.options, out: path.join(this.replay_dir, `described-${index}.json`), log: () => { } });
                }
                return await session.describeBuild({ ...options, log: () => { } });
            } finally {
                await session.close(false);
            }
        });
        this.answered.push({ options, key });
        if (!hit) {
            this.played = this.answered.length;
        }
        return result;
    }

    private async started(): Promise<HarnessSession> {
        this.session ??= await HarnessSession.start(this.started_with);
        return this.session;
    }

    private async replayAnswered(session: HarnessSession): Promise<void> {
        for (; this.played < this.answered.length; this.played++) {
            this.replay_dir ??= await fs.mkdtemp(path.join(await scratchRoot(), "clock-generator-replay-"));
            await session.record({ ...this.answered[this.played].options, out: path.join(this.replay_dir, `${this.played}.json`), log: () => { } });
        }
    }

    async close(failed = false): Promise<void> {
        await this.session?.close(failed);
        this.session = null;
        if (this.replay_dir) {
            await fs.rm(this.replay_dir, { recursive: true, force: true });
        }
    }
}
