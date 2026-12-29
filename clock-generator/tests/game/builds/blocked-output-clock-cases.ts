/**
 * One turbo belt fixture for each selection path below. The local blocked-output-clock-mechanics.test.ts verifies
 * the recorded selections, the fixture controls and the drop figures from the belt-drop calibration.
 * For each belt stack size from 1 to 4, tests/core/replays/blocked-output-clock-mechanics.test.ts runs a plain
 * clock through the block and release and measures how long the output takes to recover.
 */
export const BLOCKED_OUTPUT_GENERATED: ReadonlyMap<string, string> = new Map([
    ["blocked-output-turbo-stack-3", "shifted-swings: a hand of 15 that makes the period 1,440 ticks"],
    ["blocked-output-turbo-stack-4", "planned-belt-slack, the shortest drop (four stacks of four): the lane has room to spare"],
]);
