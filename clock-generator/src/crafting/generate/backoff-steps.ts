import type { SwingAttemptResult } from '../plan/unclocked-run-types';

/** An attempt that moves less than this share of its output is far from holding, and so are the counts next to it */
const FAR_FROM_HOLDING = 0.7;

/** Where a leap ended with counts leapt over that are still to try */
interface Landing {
    /** The count the leap went to: every count from here down to the one made is refused */
    asked: number;
    /** The count that was made, lower than the one asked for where that was refused; 0 where none could be */
    made: number;
    holds: boolean;
}

/**
 * The output swing counts a backoff tries, from the first count down to one that holds.
 *
 * It goes down in single steps as long as the attempts come near their output. Where one is far from it, the step doubles with
 * each such attempt (at most to half the count), and the counts leapt over between two such attempts are not tried. The counts
 * between the last such attempt and the first that comes near are tried one by one, from the highest, before the count the leap
 * landed on is taken or the backoff goes on under it.
 */
export class BackoffSteps {
    private leaps = true;
    private step = 1;
    private at: number;
    /** The lowest count known to be far from holding */
    private far: number;
    /** The last count could not be tried: the next one under it is, and not one a leap away */
    private passed_over = false;
    private landing: Landing | null = null;

    constructor(first: SwingAttemptResult) {
        this.at = this.far = first.terminal_swing_count;
    }

    /** The counts from here down are settled or left for later while the counts leapt over are tried; 0 at any other time */
    get floor(): number { return this.landing?.asked ?? 0; }

    /** The next count to try, 0 where none is left */
    next(): number {
        if (this.landing === null && this.at <= 1 && this.passed_over && this.leapt(this.at)) this.goBack({ asked: 0, made: 0, holds: false });
        if (this.landing !== null && this.at - 1 <= this.landing.asked) {
            this.at = this.landing.holds ? 0 : this.landing.made;
            this.landing = null;
        }
        if (this.at <= 1) return 0;
        const step = this.leaps && !this.passed_over ? this.step : 1;
        return Math.max(Math.ceil(this.at / 2), this.at - step);
    }

    /** A count that may not be tried */
    passOver(count: number): void {
        this.at = count;
        this.passed_over = true;
    }

    /** Neither the count asked for nor one under it could be made */
    refused(asked: number): void {
        if (this.landing !== null) this.at = this.landing.asked + 1;
        else if (this.leapt(asked)) this.goBack({ asked, made: 0, holds: false });
        else this.at = 0;
    }

    /** "taken" where the attempt holds and no count above it is left to try */
    tried(asked: number, attempt: SwingAttemptResult): "taken" | "go_on" {
        const { terminal_swing_count: made, holds } = attempt;
        const leapt = this.leapt(asked);
        this.at = made;
        this.passed_over = false;
        if (holds && !leapt) return "taken";
        if (!holds && isFar(attempt)) {
            this.far = made;
            this.step *= 2;
        } else if (leapt) {
            this.goBack({ asked, made, holds });
        } else {
            this.step = 1;
        }
        return "go_on";
    }

    /** No count is leapt over from here on */
    stopLeaping(): void { this.leaps = false; }

    private leapt(count: number): boolean { return this.leaps && this.step > 1 && this.far - count > 1; }

    private goBack(landing: Landing): void {
        this.landing = landing;
        this.at = this.far;
        this.passed_over = false;
        this.leaps = false;
    }
}

function isFar(attempt: SwingAttemptResult): boolean {
    return attempt.actual_output_items < attempt.expected_output_items * FAR_FROM_HOLDING;
}
