export const watchedInputs = [1, 4, 7] as const;
type InputId = typeof watchedInputs[number];

interface Position {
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

interface InputRule {
    pickup: Position;
    ingredientLimit: number;
    outputBlock: number;
    heldBackPerRepeat: number;
}

interface ClockRule {
    period: number;
    windowsPerRepeat: number;
    dropsPerWindow: number;
    inputs: Record<InputId, InputRule>;
}

export function judgeShortClock(samples: readonly ClockSample[], rule: ClockRule) {
    const first = samples[0];
    if (first?.phase !== 1) throw new Error("Recording must start at the clock wrap to 1");

    const windows: { start: number; end: number; drops: number }[] = [];
    const repeats: { start: number; drops: number[]; heldBack: Record<InputId, number>; matches: boolean }[] = [];
    let heldBack = {1: 0, 4: 0, 7: 0};
    let drops = 0;
    for (let index = 1; index < samples.length; index++) {
        const before = samples[index - 1];
        const after = samples[index];
        if (after.tick !== before.tick + 1 || after.phase !== before.phase % rule.period + 1) {
            throw new Error(`Missing tick or unexpected clock phase at tick ${after.tick}`);
        }
        // Inserter 8 handles only advanced circuits and puts them into an always-available void chest.
        drops += Math.max(0, before.terminalHand - after.terminalHand);
        for (const id of watchedInputs) {
            const arm = before.inputs[id];
            const input = rule.inputs[id];
            const atPickup = Math.hypot(arm.position.x - input.pickup.x, arm.position.y - input.pickup.y) <= 1 / 256;
            // The enabled flag and stocks from the preceding sample are the state offered to the next update.
            // Count each eligible tick the empty hand stays empty, including consecutive ticks of one enable window.
            if (arm.enabled && atPickup && arm.hand === 0 && after.inputs[id].hand === 0 && arm.source > 0
                && arm.output < input.outputBlock && arm.ingredient >= input.ingredientLimit) {
                heldBack[id]++;
            }
        }

        if (after.phase !== 1) continue;
        windows.push({start: after.tick - rule.period, end: after.tick, drops});
        drops = 0;
        if (windows.length % rule.windowsPerRepeat !== 0) continue;

        const span = windows.slice(-rule.windowsPerRepeat);
        const output = span.map(window => window.drops);
        repeats.push({
            start: span[0].start,
            drops: output,
            heldBack,
            matches: output.every(count => count === rule.dropsPerWindow)
                && watchedInputs.every(id => heldBack[id] === rule.inputs[id].heldBackPerRepeat),
        });
        heldBack = {1: 0, 4: 0, 7: 0};
    }

    return {windows, repeats, passes: repeats.some(repeat => repeat.matches)};
}
