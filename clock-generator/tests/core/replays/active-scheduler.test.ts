import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { expect, test } from "vitest";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { decompressedBytes } from "../../committed-data.cjs";
import { askCorePart, type PartStep } from "../core-part";

/**
 * src/simulation/active-scheduler-native.test.ts and active-scheduler-notifications.test.ts asked of the core: the
 * recorded alarms, wakes and sleeps replayed on the core's update list (`scheduler` steps, world/scheduling.rs), its update
 * order read back. The core's list tells no observer, so the events TypeScript's observer made are read off the steps'
 * answers: an Alarm a delivery, an Activation where `activate` changed the list, a Deactivation where `deactivate` did, an
 * Update each member `next_update` gave. The harness's own rejection of a false wake claim stays with TypeScript.
 */
type Event = { event: "Alarm" | "Activation" | "Deactivation" | "Update"; entity: string };

/** The steps of a replay and what to check of each answer, as the TypeScript replay checks it */
class Replay {
    readonly steps: PartStep[] = [];
    private readonly reads: ((answer: unknown, emitted: Event[]) => void)[] = [];

    constructor(members: string[], active: string[]) {
        this.push({ scheduler: { members, active } }, () => { });
    }

    push(step: PartStep, read: (answer: unknown, emitted: Event[]) => void) {
        this.steps.push(step);
        this.reads.push(read);
    }

    alarm(role: string, eligible: boolean) {
        this.push({ active: { member: role } }, (_, emitted) => emitted.push({ event: "Alarm", entity: role }));
        if (eligible) this.push({ activate: { member: role } }, (changed, emitted) => { if (changed) emitted.push({ event: "Activation", entity: role }); });
    }

    sleep(role: string, read: (changed: boolean) => void = () => { }) {
        this.push({ deactivate: { member: role } }, (changed, emitted) => {
            if (changed) emitted.push({ event: "Deactivation", entity: role });
            read(changed as boolean);
        });
    }

    update(expected: string | null) {
        this.push({ next_update: {} }, (role, emitted) => {
            expect(role).toBe(expected);
            if (role !== null) emitted.push({ event: "Update", entity: role as string });
        });
    }

    isActive(role: string, expected: boolean) {
        this.push({ active: { member: role } }, answer => expect(answer, `${role} active`).toBe(expected));
    }

    run(): Event[] {
        const { answers } = askCorePart(null, this.steps);
        const emitted: Event[] = [];
        answers.forEach((answer, k) => this.reads[k](answer, emitted));
        return emitted;
    }
}

interface Bound { tick: number; order: number; event: string; stage?: string }
interface ObservedEvent extends Bound { id: number; role: string; game_tick: number; awake: boolean; cause: string }
interface Projection {
    game_tick_origin: number;
    projection: { first_tick: number; last_tick: number; initial_active_order: string[] };
    events: ObservedEvent[];
    transitions: { event: string; evidence: string; role: string; from: Bound; through: Bound }[];
    comparison: { visible_reference_differences: number; observed_ticks: number };
}

const seals = new Map(fs.readFileSync(path.join(game_fixture_paths.ACTIVATION_ORDER, "SHA256SUMS"), "utf8")
    .trim().split("\n").map(line => {
        const [digest, filename] = line.split(/\s+/);
        return [filename, digest];
    }));

/** A sealed file's bytes: for a `.zst` file the JSON text it holds, which its SHA256SUMS line hashes */
const sealedBytes = (file: string): Uint8Array => file.endsWith(".zst") ? decompressedBytes(file) : fs.readFileSync(file);

function loadProjection(name: string): Projection {
    const raw = sealedBytes(path.join(game_fixture_paths.ACTIVATION_ORDER, name));
    expect(crypto.createHash("sha256").update(raw).digest("hex")).toBe(seals.get(name));
    return JSON.parse(Buffer.from(raw).toString("utf8"));
}
const sameBound = (a: Bound, b: Bound) => a.tick === b.tick && a.order === b.order;
const rolesOf = (initial: string[], events: { role: string }[]) => [...new Set([...initial, ...events.map(event => event.role)])];

/** The observed notifications and bounded outcomes replayed, as active-scheduler-native.test.ts replays them */
function replayProjection(fixture: Projection): Event[] {
    const replay = new Replay(rolesOf(fixture.projection.initial_active_order, fixture.events), fixture.projection.initial_active_order);
    for (let tick = fixture.projection.first_tick; tick <= fixture.projection.last_tick; tick++) {
        replay.push({ begin: {} }, () => { });
        const events = fixture.events.filter(event => event.tick === tick);
        let previous_order = 0;
        for (const event of events) {
            expect(event.order).toBeGreaterThan(previous_order);
            previous_order = event.order;
            expect(event.game_tick).toBe(tick + fixture.game_tick_origin);
            if (event.event === "alarm") {
                if (!event.awake) {
                    // a sleep applied only at the interval's final bound, where the member is still in the list
                    replay.sleep(event.role, changed => {
                        if (!changed) return;
                        const interval = fixture.transitions.find(transition => transition.event === "sleep"
                            && transition.role === event.role && sameBound(transition.through, event));
                        expect(interval?.evidence).toBe("inferred-between-observations");
                    });
                }
                replay.isActive(event.role, event.awake);
                const wake = fixture.transitions.find(transition => transition.event === "wake"
                    && transition.role === event.role && sameBound(transition.from, event));
                if (wake !== undefined) {
                    expect(wake.evidence).toBe("observed");
                    const completion = fixture.events.find(candidate => sameBound(candidate, wake.through));
                    expect(completion).toMatchObject({ event: "wake", stage: "end", awake: true });
                    expect(fixture.events.some(candidate => candidate.event === "wake" && candidate.stage === "begin"
                        && candidate.role === event.role && candidate.order > wake.from.order
                        && candidate.order < wake.through.order && candidate.tick === wake.through.tick)).toBe(true);
                }
                replay.alarm(event.role, wake !== undefined || event.awake);
            } else if (event.event === "update") {
                replay.update(event.role);
                expect(event.awake).toBe(true);
            } else if (event.event === "wake" && event.stage === "end") {
                replay.isActive(event.role, true);
            }
        }
        replay.update(null);
        replay.push({ end: {} }, () => { });
    }
    return replay.run();
}

test.each(["agricultural.json.zst", "agricultural-belt.json.zst", "lds-diagnostic.json.zst"])(
    "Mechanics: the core's update list reproduces observed update order in %s", name => {
        const fixture = loadProjection(name);
        expect(fixture.comparison).toEqual({ visible_reference_differences: 0, observed_ticks: 20 });
        const emitted = replayProjection(fixture);
        for (const [actual, observed] of [["Alarm", "alarm"], ["Update", "update"]]) {
            expect(emitted.filter(it => it.event === actual).map(it => it.entity))
                .toEqual(fixture.events.filter(it => it.event === observed).map(it => it.role));
        }
        expect(emitted.filter(it => it.event === "Activation").map(it => it.entity))
            .toEqual(fixture.transitions.filter(it => it.event === "wake").map(it => it.role));
    });

interface NativeNotification {
    event: "alarm" | "wake" | "sleep" | "update";
    role: string;
    probe_tick: number;
    order: number;
    end_order: number;
    cause: string;
    before: { awake: boolean };
    after: { awake: boolean };
    evidence: string;
}

interface Notifications {
    initial_active_order: string[];
    window: { first_tick: number; last_tick: number };
    events: NativeNotification[];
}

function load(folder: string): Notifications {
    for (const line of fs.readFileSync(path.join(folder, "SHA256SUMS"), "utf8").trim().split("\n")) {
        const [hash, filename] = line.split(/\s+/);
        expect(crypto.createHash("sha256").update(sealedBytes(path.join(folder, filename))).digest("hex")).toBe(hash);
    }
    return JSON.parse(Buffer.from(sealedBytes(path.join(folder, "observations.json.zst"))).toString("utf8"));
}

/** The observed notifications replayed, as active-scheduler-notifications.test.ts replays them */
function replayNotifications(fixture: Notifications): Event[] {
    const replay = new Replay(rolesOf(fixture.initial_active_order, fixture.events), fixture.initial_active_order);
    for (let tick = fixture.window.first_tick; tick <= fixture.window.last_tick; tick++) {
        let phase_open = false;
        for (const event of fixture.events.filter(it => it.probe_tick === tick)) {
            expect(event.evidence).toBe("observed");
            if (event.event === "update") {
                if (!phase_open) {
                    // Native callback Alarms preceding the first Update are eligible in that phase;
                    // later finish-dispatch/source Alarms are supplied while this observed phase remains open.
                    replay.push({ begin: {} }, () => { });
                    phase_open = true;
                }
                expect(event.before.awake).toBe(true);
                replay.update(event.role);
            } else if (event.event === "alarm") {
                replay.isActive(event.role, event.before.awake);
                const attaches = fixture.events.some(it => it.event === "wake" && it.role === event.role
                    && it.order > event.order && it.order < event.end_order);
                replay.alarm(event.role, attaches);
            } else if (event.event === "wake") {
                expect(event.before).toEqual({ awake: false });
                expect(event.after).toEqual({ awake: true });
                replay.isActive(event.role, true);
            } else {
                expect(event.before).toEqual({ awake: true });
                expect(event.after).toEqual({ awake: false });
                replay.isActive(event.role, true);
                replay.sleep(event.role);
            }
        }
        if (phase_open) {
            replay.update(null);
            replay.push({ end: {} }, () => { });
        }
    }
    return replay.run();
}

test.each([
    { name: "partial source hands", folder: game_fixture_paths.PARTIAL_HAND_NOTIFICATIONS,
        counts: { Alarm: 14, Activation: 6, Deactivation: 6, Update: 20 } },
    { name: "condition assignments", folder: game_fixture_paths.CONDITION_WRITE_NOTIFICATIONS,
        counts: { Alarm: 26, Activation: 15, Deactivation: 21, Update: 42 } },
])("Mechanics: observed notifications and the core's membership changes for $name", ({ folder, counts }) => {
    const fixture = load(folder);
    const emitted = replayNotifications(fixture);
    expect(emitted.map(it => [it.event, it.entity])).toEqual(fixture.events.map(it => [({ alarm: "Alarm", wake: "Activation", sleep: "Deactivation", update: "Update" } as const)[it.event], it.role]));
    for (const event of ["Alarm", "Activation", "Deactivation", "Update"] as const) {
        expect(emitted.filter(it => it.event === event)).toHaveLength(counts[event]);
    }
});
