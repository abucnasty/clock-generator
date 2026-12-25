/** An inserter beside the track: `in` fills the wagon from its chest, `out` empties the wagon into its chest */
export interface LineInserter {
    side: "in" | "out";
    y: number;
    name: "inserter" | "fast-inserter" | "stack-inserter";
    quality?: string;
    filters?: string[];
    /** What its chest holds at the start */
    chest?: [item: string, count: number][];
}

/** A locomotive with one cargo wagon behind it */
export interface LineTrain {
    /** Where its front is at the start; it drives towards lower y */
    front: number;
    records: { station: string; ticks: number }[];
    cargo?: [slot: number, item: string, count: number][];
    filters?: [slot: number, item: string][];
    manual?: boolean;
}

export type LineAction = { t: number } & (
    | { act: "manual"; train: number; value: boolean }
    | { act: "speed"; train: number; value: number }
    | { act: "open"; value: number }
);

/** A straight track with its trains and inserters (probe.lua); y 0 is the train stop of the station */
export interface TrainLine {
    name: string;
    from: number;
    to: number;
    stops: { name: string; y: number; limit?: number }[];
    signals?: { y: number; closed?: boolean }[];
    trains: LineTrain[];
    inserters: LineInserter[];
    actions?: LineAction[];
}

/** One game run: lines side by side, logged every tick */
export interface TrainRun {
    name: string;
    ticks: number;
    lines: TrainLine[];
}

/** 1,000 copper plates in the wagon's last ten slots: an emptying inserter takes the last slot first, so it never runs dry */
const copper_at_the_end: [number, string, number][] = Array.from({length: 10}, (_, index) => [31 + index, "copper-plate", 100]);

const stack_pair: LineInserter[] = [
    {side: "in", y: 10, name: "stack-inserter", quality: "legendary", chest: [["iron-plate", 4000]]},
    {side: "out", y: 10, name: "stack-inserter", quality: "legendary"},
];

/** The track of a line with two trains: rail signals keep them apart, the second one leaves as far as the last signal */
const two_train_track = {
    from: 80, to: -100,
    stops: [{name: "station", y: 0}, {name: "exit", y: -80}],
    signals: [{y: 58}, {y: 18}, {y: -4}, {y: -20}],
};

/** The two trains of a line: the first stands for `ticks`, the second for `next_ticks` */
const twoTrains = (ticks: number, next_ticks: number, cargo = copper_at_the_end): LineTrain[] => [
    {front: 40, records: [{station: "station", ticks}, {station: "exit", ticks: 100_000}], cargo},
    {front: 60, records: [{station: "station", ticks: next_ticks}, {station: "exit", ticks: 100_000}], cargo},
];

/** A second train follows the first at the same stop */
const next_train: TrainRun = {
    name: "next-train", ticks: 900, lines: [{name: "next-train", ...two_train_track, trains: twoTrains(120, 120), inserters: stack_pair}],
};

/** A pair of plain inserters: the hand of 4 swings once in 70 ticks */
const slow_pair: LineInserter[] = [
    {side: "in", y: 10, name: "inserter", chest: [["iron-plate", 4000]]},
    {side: "out", y: 10, name: "inserter"},
];

/** A wagon with 39 slots of 100 copper plates and `last` iron plates in the last slot */
const nearlyFull = (last: number): [number, string, number][] =>
    [...Array.from({length: 39}, (_, index): [number, string, number] => [index + 1, "copper-plate", 100]), [40, "iron-plate", last]];

/** The hand at departure: the first train leaves one tick later on each stack line (its cycle has 8 ticks), 9 later on each slow one */
const departure: TrainRun = {
    name: "departure", ticks: 900, lines: [
        ...Array.from({length: 8}, (_, phase): TrainLine =>
            ({name: `stack-${phase}`, ...two_train_track, trains: twoTrains(120 + phase, 120), inserters: stack_pair})),
        ...Array.from({length: 8}, (_, phase): TrainLine =>
            ({name: `slow-${phase}`, ...two_train_track, trains: twoTrains(150 + 9 * phase, 150), inserters: slow_pair})),
        // hands that wait at the wagon with some or all of their items when the train leaves (stack inserters wait for a full hand)
        {name: "room-for-half-a-hand", ...two_train_track, inserters: [stack_pair[0]],
            trains: [{...twoTrains(120, 120)[0], cargo: nearlyFull(92)}, {...twoTrains(120, 120)[1], cargo: []}]},
        {name: "full-wagon", ...two_train_track, inserters: [stack_pair[0]],
            trains: [{...twoTrains(120, 120)[0], cargo: nearlyFull(100)}, {...twoTrains(120, 120)[1], cargo: []}]},
        {name: "five-in-the-wagon", ...two_train_track, inserters: [stack_pair[1]],
            trains: [{...twoTrains(120, 120)[0], cargo: [[40, "copper-plate", 5]]}, twoTrains(120, 120)[1]]},
        {name: "five-in-the-chest", ...two_train_track, inserters: [{...stack_pair[0], chest: [["iron-plate", 5]]}], trains: twoTrains(120, 120)},
    ],
};

const slotsOnlyFor = (item: string, slots = 40): [number, string][] => Array.from({length: slots}, (_, index) => [index + 1, item]);

/** The track of a line with three trains */
const three_train_track = {...two_train_track, from: 100, signals: [{y: 78}, ...two_train_track.signals]};

const train = (front: number, ticks: number, wagon: Pick<LineTrain, "cargo" | "filters">): LineTrain =>
    ({front, records: [{station: "station", ticks}, {station: "exit", ticks: 100_000}], ...wagon});

/** The filling inserter of a station for two items: both lie in its chest */
const twoItems = (inserter: LineInserter): LineInserter => ({...inserter, chest: [["iron-plate", 2000], ["copper-plate", 2000]]});

const iron_only = {filters: slotsOnlyFor("iron-plate")}, copper_only = {filters: slotsOnlyFor("copper-plate")};

/** The second train's wagon does not take, or does not hold, the item left in the hand by the first */
const other_item: TrainRun = {
    name: "other-item", ticks: 1000, lines: [
        {name: "stack-kept", ...three_train_track, inserters: [twoItems(stack_pair[0])],
            trains: [train(40, 123, iron_only), train(60, 120, copper_only), train(80, 120, iron_only)]},
        {name: "stack-empty", ...two_train_track, inserters: [twoItems(stack_pair[0])],
            trains: [train(40, 120, iron_only), train(60, 120, copper_only)]},
        {name: "slow-kept", ...two_train_track, inserters: [twoItems(slow_pair[0])],
            trains: [train(40, 150, iron_only), train(60, 200, copper_only)]},
        {name: "slow-empty", ...two_train_track, inserters: [twoItems(slow_pair[0])],
            trains: [train(40, 186, iron_only), train(60, 200, copper_only)]},
        {name: "one-slot-open", ...two_train_track, inserters: [twoItems(stack_pair[0])],
            trains: [train(40, 123, iron_only), train(60, 120, {filters: [...slotsOnlyFor("copper-plate", 39), [40, "iron-plate"]]})]},
        {name: "part-hand-other-item", ...three_train_track, inserters: [stack_pair[1]],
            trains: [train(40, 120, {cargo: [[40, "copper-plate", 5]]}), train(60, 120, {cargo: [[40, "iron-plate", 100]]}),
                train(80, 120, {cargo: copper_at_the_end})]},
        {name: "part-hand-both-items", ...two_train_track, inserters: [stack_pair[1]],
            trains: [train(40, 120, {cargo: [[40, "copper-plate", 5]]}),
                train(60, 120, {cargo: [[1, "copper-plate", 100], [40, "iron-plate", 100]]})]},
    ],
};

const one_train_track = {from: 70, to: -80, stops: [{name: "station", y: 0}, {name: "exit", y: -60}]};
const to_exit = {records: [{station: "exit", ticks: 100_000}], cargo: copper_at_the_end};

/** Trains that stand beside the inserters without being at the stop, and trains that do not stop */
const standing: TrainRun = {
    name: "standing", ticks: 700, lines: [
        // no stop at the station: held by a red signal beside it until tick 400
        {name: "red-signal", ...one_train_track, signals: [{y: 0, closed: true}], inserters: stack_pair,
            trains: [{front: 40, ...to_exit}], actions: [{t: 400, act: "open", value: 1}]},
        // the same, switched to manual mode while it waits there
        {name: "red-signal-to-manual", ...one_train_track, signals: [{y: 0, closed: true}], inserters: stack_pair,
            trains: [{front: 40, ...to_exit}], actions: [{t: 300, act: "manual", train: 1, value: true}]},
        // placed beside the inserters in automatic mode with an empty schedule
        {name: "no-schedule", ...one_train_track, inserters: stack_pair, trains: [{front: 1, records: [], cargo: copper_at_the_end}]},
        // its time at the station is over and the signal right after the stop is red
        {name: "red-signal-after-station", ...one_train_track, signals: [{y: 0, closed: true}], inserters: stack_pair,
            trains: [train(40, 120, {cargo: copper_at_the_end})], actions: [{t: 450, act: "open", value: 1}]},
        {name: "destination-full", ...one_train_track, stops: [{name: "station", y: 0}, {name: "exit", y: -60, limit: 0}], inserters: stack_pair,
            trains: [train(40, 120, {cargo: copper_at_the_end})]},
        {name: "no-path", ...one_train_track, stops: [{name: "station", y: 0}], inserters: stack_pair,
            trains: [train(40, 120, {cargo: copper_at_the_end})]},
        // switched to manual while it stands at the station, and back
        {name: "manual-at-station", ...one_train_track, inserters: stack_pair, trains: [train(40, 120, {cargo: copper_at_the_end})],
            actions: [{t: 220, act: "manual", train: 1, value: true}, {t: 450, act: "manual", train: 1, value: false}]},
        // placed beside the inserters in manual mode, never at the station; drives off to the exit at tick 300
        {name: "manual-parked", ...one_train_track, inserters: stack_pair, trains: [{front: 1, manual: true, ...to_exit}],
            actions: [{t: 300, act: "manual", train: 1, value: false}]},
        // switched to manual while it brakes for the station
        {name: "manual-while-braking", ...one_train_track, inserters: stack_pair, trains: [train(40, 120, {cargo: copper_at_the_end})],
            actions: [{t: 140, act: "manual", train: 1, value: true}]},
        // rolls past in manual mode at 0.02 tiles a tick, held at that speed by the script for 100 ticks, then rolls out
        {name: "creeping", ...one_train_track, inserters: stack_pair, trains: [{front: 3, manual: true, ...to_exit}],
            actions: Array.from({length: 100}, (_, index): LineAction => ({t: 50 + index, act: "speed", train: 1, value: 0.02}))},
        {name: "passing", ...one_train_track, inserters: stack_pair, trains: [{front: 40, ...to_exit}]},
    ],
};

export const TRAIN_RUNS: TrainRun[] = [next_train, departure, other_item, standing];
