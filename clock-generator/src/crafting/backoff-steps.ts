import type { SwingAttemptResult } from './plan/unclocked-run-types';

/** An attempt that moves less than this share of its output is far from holding, and so are the counts next to it */
const FAR_FROM_HOLDING = 0.7;

/**
 * The output swing counts a backoff tries, from the first count down to one that holds.
 *
 * It goes down in single steps as long as the attempts come near their output. Where one is far from it, the step doubles with
 * each such attempt (at most to half the count), and the counts leapt over between two such attempts are not tried. The counts
 * between the last such attempt and the first that comes near are tried one by one, from the highest.
 */
export class BackoffSteps {
    /** False where the counts can only be tried downwards: no count is leapt over from there on */
    leaps = true;
    private step = 1;
    private at: number;
    /** The lowest count known to be far from holding: what lies under it and above a count that came near is still to try */
    private far: number;
    /** A count that came near after a leap and did not hold: it is not tried again on the way down */
    private near = 0;

    constructor(first: SwingAttemptResult) {
        this.at = this.far = first.terminal_swing_count;
    }

    next(): number {
        if (this.at - 1 === this.near) this.at = this.near;
        const step = this.leaps ? this.step : 1;
        return this.at <= 1 ? 0 : Math.max(Math.ceil(this.at / 2), this.at - step);
    }

    /** A count that may not be tried */
    passOver(count: number): void { this.at = count; }

    /** "taken" where the attempt holds and no count above it is left to try */
    tried(attempt: SwingAttemptResult): "taken" | "go_on" {
        const count = attempt.terminal_swing_count;
        const leapt = this.leaps && this.far - count > 1 && this.step > 1;
        this.at = count;
        if (attempt.holds && !leapt) return "taken";
        if (!attempt.holds && isFar(attempt)) {
            this.far = count;
            this.step *= 2;
            return "go_on";
        }
        if (leapt) {
            this.at = this.far;
            if (!attempt.holds) this.near = count;
        }
        this.step = 1;
        this.leaps &&= !leapt;
        return "go_on";
    }
}

function isFar(attempt: SwingAttemptResult): boolean {
    return attempt.actual_output_items < attempt.expected_output_items * FAR_FROM_HOLDING;
}
