import { Duration } from "./duration";

export class OpenRange {

    public static from(start:number, end: number): OpenRange {
        return new OpenRange(start, end);
    }

    public static fromStartAndDuration(start: number, duration: number): OpenRange {
        return new OpenRange(start, start + duration - 1);
    }

    /** Inclusive ticks from a modulo-normalized start, split at most once at the span boundary. */
    public static wrappedFromStartAndDuration(start: number, ticks: number, span: number): OpenRange[] {
        const first = ((start % span) + span) % span;
        const last = first + ticks - 1;
        return last < span ? [OpenRange.from(first, last)] : [OpenRange.from(first, span - 1), OpenRange.from(0, last - span)];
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

    public static inverse(ranges: OpenRange[], total_range: OpenRange): OpenRange[] {
        const reduced_ranges = OpenRange.reduceRanges(ranges);
        const inverse_ranges: OpenRange[] = [];
        let current_start = total_range.start_inclusive;

        for (const range of reduced_ranges) {
            if (current_start < range.start_inclusive) {
                inverse_ranges.push(new OpenRange(current_start, range.start_inclusive - 1));
            }
            current_start = range.end_inclusive + 1;
        }

        if (current_start <= total_range.end_inclusive) {
            inverse_ranges.push(new OpenRange(current_start, total_range.end_inclusive));
        }

        return inverse_ranges;
    }

    public static merge(ranges: OpenRange[]): OpenRange {
        if (ranges.length === 0) {
            throw new Error("Cannot merge empty range list");
        }
        const start = Math.min(...ranges.map(r => r.start_inclusive));
        const end = Math.max(...ranges.map(r => r.end_inclusive));
        return new OpenRange(start, end);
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

    public overlaps(other: OpenRange): boolean {
        return this.start_inclusive <= other.end_inclusive && other.start_inclusive <= this.end_inclusive;
    }

    public toString(): string {
        return `[${this.start_inclusive}, ${this.end_inclusive}]`;
    }
}
