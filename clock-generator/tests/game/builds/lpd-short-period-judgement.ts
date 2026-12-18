export const watched_inputs = [1, 4, 7] as const;
export type InputId = typeof watched_inputs[number];

export interface Position {
    x: number;
    y: number;
}

export interface InputSample {
    enabled: boolean;
    hand: number;
    position: Position;
    source: number;
    output: number;
    ingredient: number;
}

export interface ClockSample {
    tick: number;
    phase: number;
    terminalHand: number;
    inputs: Record<InputId, InputSample>;
}

export interface InputLimits {
    ingredient_limit: number;
    output_block: number;
}

interface InputRule extends InputLimits {
    pickup: Position;
    held_back_per_repeat: number;
}

interface ClockRule {
    period: number;
    windows_per_repeat: number;
    drops_per_window: number;
    inputs: Record<InputId, InputRule>;
}

export type HeldBackSample = Omit<InputSample, "position"> & {at_pickup: boolean};

export function gamePickupSample(sample: InputSample, pickup: Position): HeldBackSample {
    const at_pickup = Math.hypot(sample.position.x - pickup.x, sample.position.y - pickup.y) <= 1 / 256;
    return {...sample, at_pickup};
}

/** Count the update from its starting state. A returning hand is counted only once it starts an update at the pickup. */
export function heldBackPickup(before: HeldBackSample, next_hand: number, limits: InputLimits): boolean {
    return before.enabled && before.at_pickup && before.hand === 0 && next_hand === 0 && before.source > 0
        && before.output < limits.output_block && before.ingredient >= limits.ingredient_limit;
}

export function judgeShortClock(samples: readonly ClockSample[], rule: ClockRule) {
    const first = samples[0];
    if (first?.phase !== 1) throw new Error("Recording must start at the clock wrap to 1");

    const windows: { start: number; end: number; drops: number }[] = [];
    const repeats: { start: number; drops: number[]; held_back: Record<InputId, number>; matches: boolean }[] = [];
    let held_back = {1: 0, 4: 0, 7: 0};
    let drops = 0;
    for (let index = 1; index < samples.length; index++) {
        const before = samples[index - 1];
        const after = samples[index];
        if (after.tick !== before.tick + 1 || after.phase !== before.phase % rule.period + 1) {
            throw new Error(`Missing tick or unexpected clock phase at tick ${after.tick}`);
        }
        // Inserter 8 handles only advanced circuits and puts them into an always-available void chest.
        drops += Math.max(0, before.terminalHand - after.terminalHand);
        for (const id of watched_inputs) {
            const input = rule.inputs[id];
            if (heldBackPickup(gamePickupSample(before.inputs[id], input.pickup), after.inputs[id].hand, input)) held_back[id]++;
        }

        if (after.phase !== 1) continue;
        windows.push({start: after.tick - rule.period, end: after.tick, drops});
        drops = 0;
        if (windows.length % rule.windows_per_repeat !== 0) continue;

        const span = windows.slice(-rule.windows_per_repeat);
        const output = span.map(window => window.drops);
        repeats.push({
            start: span[0].start,
            drops: output,
            held_back,
            matches: output.every(count => count === rule.drops_per_window)
                && watched_inputs.every(id => held_back[id] === rule.inputs[id].held_back_per_repeat),
        });
        held_back = {1: 0, 4: 0, 7: 0};
    }

    return {windows, repeats, passes: repeats.some(repeat => repeat.matches)};
}
