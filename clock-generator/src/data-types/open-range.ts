import { Duration } from "./duration";
import { mod } from "./fraction";

export class OpenRange {

    public static from(start:number, end: number): OpenRange {
        return new OpenRange(start, end);
    }

    public static fromStartAndDuration(start: number, duration: number): OpenRange {
        return new OpenRange(start, start + duration - 1);
    }

    /** Inclusive ticks from a modulo-normalized start, split at most once at the span boundary. */
    public static wrappedFromStartAndDuration(start: number, ticks: number, span: number): OpenRange[] {
        const first = mod(start, span);
        const last = first + ticks - 1;
        return last < span ? [OpenRange.from(first, last)] : [OpenRange.from(first, span - 1), OpenRange.from(0, last - span)];
    }

    /** Whether `[start, end]` is a whole-tick inclusive window inside `[0, span)`. */
    public static isValidInSpan(start: number, end: number, span: number): boolean {
        return Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end && end < span;
    }

    /** Whether these inclusive ranges unite to cover `[0, span - 1]` with no gap or overshoot. */
    public static coversWholeSpan(ranges: readonly OpenRange[], span: number): boolean {
        const union = OpenRange.reduceRanges([...ranges]);
        return union.length === 1 && union[0].start_inclusive === 0 && union[0].end_inclusive === span - 1;
    }

    public static reduceRanges(ranges: OpenRange[], overlap_threshold: number = 1): OpenRange[] {
        if (ranges.length === 0) {
            return [];
        }

        const sorted_ranges = ranges.slice().sort((a, b) => a.start_inclusive - b.start_inclusive);
        const reduced_ranges: OpenRange[] = [];
        let current_range = sorted_ranges[0];
        for (let i = 1; i < sorted_ranges.length; i++) {
            const next_range = sorted_ranges[i];
            if (current_range.end_inclusive + overlap_threshold >= next_range.start_inclusive) {
                // overlapping or contiguous ranges, merge them
                current_range = new OpenRange(
                    current_range.start_inclusive,
                    Math.max(current_range.end_inclusive, next_range.end_inclusive)
                );
            } else {
                // no overlap, push the current range and move to the next
                reduced_ranges.push(current_range);
                current_range = next_range;
            }
        }
        // push the last range
        reduced_ranges.push(current_range);
        return reduced_ranges;
    }

    constructor(
        public readonly start_inclusive: number,
        public readonly end_inclusive: number,
    ) {}

    public duration(): Duration {
        return Duration.ofTicks(this.end_inclusive - this.start_inclusive);
    }

    public contains(value: number): boolean {
        return value >= this.start_inclusive && value <= this.end_inclusive;
    }

    public toString(): string {
        return `[${this.start_inclusive}, ${this.end_inclusive}]`;
    }
}
