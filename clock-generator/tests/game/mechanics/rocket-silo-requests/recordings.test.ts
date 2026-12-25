import {describe, expect, test} from "vitest";
import {DELIVERED, FREED, FREED_AFTER, PULSE, REQUEST, REQUESTED, REQUEST_AGAIN, REQUEST_ENDS, STOPPED, SWITCH_OFF, SWITCH_ON, TURNS} from "./cases";
import {at, between, changesOf, loadRecording, platformChangesOf, type SiloRecording} from "./recording";

/**
 * The two retained runs of rocket silos under a platform's request (rocket-silo-requests.game.test.ts, probe.lua), read offline.
 * Row t is the state before the game's update of tick t, so what that update does is first seen in row t + 1. See README.md.
 */
const requests = loadRecording("requests"), delivery = loadRecording("delivery");
/** The steps of a launch, in rows after the first that shows it: those of an order by script in ../rocket-silo */
const STEPS: [number, string][] = [[0, "launch_starting"], [1, "launch_started"], [121, "engine_starting"], [451, "arms_retract"],
    [555, "rocket_flying"], [933, "doors_opened"], [934, "rocket_rising"], [1510, "arms_advance"], [1617, "rocket_ready"]];

const statuses = (recording: SiloRecording, cell: string) =>
    between(recording, cell, "silo_status", recording.first, recording.last).map(([t, status]): [number, string] => [t, recording.info.silo_status[String(status)]]);
/** The rows that first show a launch */
const launches = (recording: SiloRecording, cell: string) => statuses(recording, cell).filter(([, status]) => status === "launch_starting").map(([t]) => t);
const hand = (recording: SiloRecording, cell: string, inserter: string, from = recording.first, to = recording.last) => between(recording, cell, `${inserter}.hand`, from, to);
const cargo = (recording: SiloRecording, cell: string, t: number) => at(recording, cell, "cargo", t);

test.each([[requests, REQUESTED], [delivery, DELIVERED]] as const)("the setup of run %# held", (recording, run) => {
    expect(recording.info.checks).toEqual([]);
    expect(recording.info.cells.map(cell => cell.name)).toEqual(run.cells.map(cell => cell.name));
    expect(recording.info.cells.every(cell => cell.crafting_speed === 1 && cell.quality === "normal")).toBe(true);
});

describe("a launch by a platform's request", () => {
    test.each(["request-one", "request-waiting", "request-ends", "switch-robots", "script-waiting"])("%s: has the steps of a launch by script", cell => {
        const start = launches(requests, cell)[0];
        expect(statuses(requests, cell).filter(([t]) => t >= start && t <= start + 1617).map(([t, status]) => [t - start, status])).toEqual(STEPS);
    });

    test("it takes the cargo out of the silo in its first row, into a pod bound for the platform", () => {
        const [start] = launches(requests, "request-one");
        expect([cargo(requests, "request-one", start - 1), cargo(requests, "request-one", start)]).toEqual(["iron-plate=1000", ""]);
        expect(at(requests, "request-one", "pod_cargo", start)).toBe("iron-plate=1000");
        expect(at(requests, "request-one", "pod_to", start)).toBe("one");
    });

    test("it starts 0 to 4 rows after the last item, and with a full cargo 0 to 3 rows after the next rocket is ready", () => {
        expect(changesOf(requests, "request-one", "cargo").filter(([, items]) => items === "iron-plate=1000")[0][0]).toBe(501);
        expect(launches(requests, "request-one")).toEqual([504, 504 + 1617 + 3]);
        // nine hands drop the last 136 plates in the update that starts the launch
        expect([cargo(requests, "request-nine", 52), cargo(requests, "request-nine", 53), at(requests, "request-nine", "pod_cargo", 53)]).toEqual(["copper-plate=864", "", "copper-plate=1000"]);
        expect(launches(requests, "request-nine")).toEqual([53, 53 + 1617, 53 + 1617 + 1618]);
        expect([cargo(requests, "switch-robots", 831), cargo(requests, "switch-robots", 832)]).toEqual(["electronic-circuit=1996", "electronic-circuit=2000"]);
        expect(launches(requests, "switch-robots")).toEqual([836]);
    });

    test("ten full silos start in the same tick for a request of ten rockets", () => {
        const starts = REQUESTED.cells.filter(cell => cell.name.startsWith("several-")).map(cell => launches(requests, cell.name));
        expect(starts).toEqual(Array.from({length: 10}, () => [REQUEST + 4]));
    });

    test("one of four full silos starts for a request of one rocket", () => {
        expect([1, 2, 3, 4].map(k => launches(requests, `one-for-many-${k}`))).toEqual([[REQUEST + 2], [], [], []]);
    });

    test("half a rocket does not start for a request of a full one", () => {
        expect(launches(requests, "partly")).toEqual([]);
    });

    test("when the request ends, inserters load on and nothing starts; when it returns, the full rocket does", () => {
        expect(cargo(requests, "request-ends", REQUEST_ENDS)).toBe("iron-gear-wheel=496");
        expect(cargo(requests, "request-ends", REQUEST_AGAIN)).toBe("iron-gear-wheel=1000");
        expect(launches(requests, "request-ends")).toEqual([REQUEST_AGAIN + 4]);
    });

    test("full silos start one row after the request when one platform asks, and two rows after it beside 9 or 29 that ask in vain", () => {
        const late = Object.fromEntries(TURNS.map(({name, from}) => [name, launches(delivery, name).map(t => t - from)]));
        expect(late).toEqual({"alone-1": [1], "alone-2": [1], "alone-3": [1], "alone-pulse": [1], "nine-1": [2], "nine-2": [2], "nine-3": [2], "nine-pulse": [],
            "many-1": [2], "many-2": [2], "many-3": [2], "many-pulse-10": [2], "many-pulse-40": [2]});
    });

    test("a request of one tick can be missed", () => {
        expect(platformChangesOf(requests, "pulse", "asks").slice(1)).toEqual([[PULSE, true], [PULSE + 1, false]]);
        expect([1, 2, 3].map(k => launches(requests, `pulse-${k}`))).toEqual([[], [], []]);
    });
});

describe("a full hand that waits at the launch", () => {
    test("drops a tick after an order by script, but sleeps through a launch by request until the silo crafts again", () => {
        expect(hand(requests, "script-waiting", "i1")[0]).toEqual([REQUEST + 1, ""]);
        const [start] = launches(requests, "request-waiting");
        expect(hand(requests, "request-waiting", "i1")[0]).toEqual([start + 934, ""]);
        expect(between(requests, "request-waiting", "fuel", start, start + 934)).toEqual([[start + 933, 83]]);
    });

    test("it is not refused: stopped and freed again, or freed for the first time, it drops in the middle of the launch", () => {
        expect(launches(delivery, "hand-woken")).toEqual([REQUEST + 1]);
        expect(hand(delivery, "hand-woken", "i1")[0]).toEqual([302, ""]);
        expect(hand(delivery, "hand-freed", "i1")[0]).toEqual([304, ""]);
    });

    test("an empty hand takes nothing new until the next rocket is made", () => {
        const [start] = launches(requests, "request-nine");
        for (let k = 2; k <= 9; k++) expect(hand(requests, "request-nine", `i${k}`, start + 1)[0]).toEqual([start + 934, "copper-plate=16"]);
    });
});

describe("automatic requests from space platforms", () => {
    test.each(["switch-on", "switch-requested"])("%s: a full hand keeps its items and an empty one takes none, also when freed again", cell => {
        for (const inserter of ["i1", "i2"]) expect(hand(requests, cell, inserter)).toEqual([]);
        expect(changesOf(requests, cell, "cargo")).toEqual([[requests.first, ""]]);
        expect(at(requests, cell, "silo_can_insert", requests.last)).toBe(false);
    });

    test("the same silo loads as soon as the switch is off", () => {
        expect(cargo(requests, "switch-turned", SWITCH_OFF)).toBe("");
        expect(cargo(requests, "switch-turned", SWITCH_OFF + 1)).toBe("sulfur=16");
        expect([hand(requests, "switch-turned", "i1")[0], hand(requests, "switch-turned", "i2")[0]]).toEqual([[SWITCH_OFF + 1, ""], [SWITCH_OFF + 1, "sulfur=16"]]);
        expect(cargo(requests, "switch-turned", SWITCH_ON)).toBe("sulfur=1000");
        expect(cargo(requests, "switch-off", 199)).toBe("sulfur=1000");
    });

    test("turned on, it moves the cargo into the silo's trash slots", () => {
        expect(changesOf(delivery, "turned-on-full", "cargo")).toEqual([[delivery.first, "explosives=500"], [REQUEST + 1, ""]]);
        expect(changesOf(delivery, "turned-on-full", "trash")).toEqual([[delivery.first, ""], [REQUEST + 1, "explosives=500"]]);
        expect(cargo(requests, "switch-turned", SWITCH_ON + 1)).toBe("");
    });

    test("ingredients still go into their slots", () => {
        expect(changesOf(requests, "switch-ingredients", "fuel")).toEqual([[requests.first, 1], [54, 17]]);
    });

    test("a drill's ore stays out, and goes in once the switch is off", () => {
        expect(changesOf(requests, "drill-switch-off", "cargo")).toEqual([[requests.first, ""], [2, "iron-ore=199"], [3, "iron-ore=399"], [4, "iron-ore=500"]]);
        expect(changesOf(requests, "drill-switch-turned", "cargo")).toEqual([[requests.first, ""], [SWITCH_OFF + 1, "iron-ore=199"], [SWITCH_OFF + 2, "iron-ore=399"], [SWITCH_OFF + 3, "iron-ore=500"]]);
        // it mined one tick's ore and holds it
        expect(between(requests, "drill-switch-turned", "drill.progress", 0, SWITCH_OFF)).toEqual([[1, 0.25]]);
        expect(between(requests, "drill-switch-turned", "drill.bonus", 0, SWITCH_OFF)).toEqual([[1, 0.975]]);
    });
});

describe("while such a silo asks robots for its cargo", () => {
    test("a hand that holds the wanted item drops it, one with another item does not, and an empty one takes nothing", () => {
        expect([at(delivery, "hands", "wanted", FREED), at(delivery, "hands", "wanted", launches(delivery, "hands")[0])]).toEqual([500, 0]);
        expect(hand(delivery, "hands", "i2")).toEqual([[FREED + 4, ""]]);
        expect([cargo(delivery, "hands", FREED + 3), cargo(delivery, "hands", FREED + 4)]).toEqual(["coal=80", "coal=96"]);
        for (const inserter of ["i3", "i4"]) expect(hand(delivery, "hands", inserter)).toEqual([]);
    });

    test("a hand that waited there before is not woken by the request, and one freed after the launch is refused", () => {
        expect(hand(delivery, "hands", "i1")).toEqual([]);
        expect(launches(delivery, "hands")[0]).toBeLessThan(FREED_AFTER);
        expect(hand(delivery, "hands", "i5")).toEqual([]);
    });

    test("what the silo wants decides, not the robots on their way", () => {
        expect([at(delivery, "stopped", "wanted", STOPPED.freed), at(delivery, "stopped", "coming", STOPPED.freed)]).toEqual([500, 0]);
        expect(hand(delivery, "stopped", "i1")).toEqual([[STOPPED.freed + 4, ""]]);
        expect(hand(delivery, "stopped", "i2")).toEqual([]);
        expect(at(delivery, "stopped", "wanted", STOPPED.freed_after)).toBe(0);
        expect(hand(delivery, "stopped", "i3")).toEqual([]);
    });

    test("when the request ends, the cargo goes into the trash slots", () => {
        expect(cargo(delivery, "stopped", STOPPED.request_ends)).toBe("");
        expect(changesOf(delivery, "stopped", "trash")).toEqual([[delivery.first, ""], [STOPPED.request_ends, "stone=96"]]);
    });

    test("a drill's ore goes in when it is the wanted item, and stays out when it is not", () => {
        expect(between(delivery, "drill", "cargo", FREED, FREED + 4)).toEqual([[FREED + 2, "iron-ore=279"], [FREED + 3, "iron-ore=479"], [FREED + 4, "iron-ore=500"]]);
        expect(launches(delivery, "drill")).toEqual([FREED + 5]);
        expect(changesOf(delivery, "drill-other", "cargo").every(([, items]) => !String(items).includes("iron-ore"))).toBe(true);
        expect(at(delivery, "drill-other", "pod_cargo", launches(delivery, "drill-other")[0])).toBe("copper-ore=500");
        expect(at(delivery, "drill-other", "drill.progress", delivery.last)).toBe(0.25);
    });
});
