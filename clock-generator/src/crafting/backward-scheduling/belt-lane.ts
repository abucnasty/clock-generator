/** Places on a lane are counted in this many parts of a tile, and a stack takes up a quarter of a tile */
export const PARTS_PER_TILE = 256;
export const STACK_PARTS = 64;
/** What the supply may be short of a whole stack by rounding */
const SUPPLY_EPS = 1e-9;

interface LaneFacts {
    /** The parts of a tile that the lane moves in a tick */
    readonly speed: number;
    /** The items of a stack */
    readonly stack: number;
    /** The items that come onto the lane in a tick */
    readonly supply: number;
    /** The items that leave the lane at its end in a tick, 0 for a dead end */
    readonly drain: number;
    readonly length_tiles: number;
    /** Where underground entrances cut the lane into lines, in tiles from its entry, null for one line */
    readonly line_ends: readonly number[] | null;
}

/** The lines of a lane, which move one after the other. The first one is at the entry. */
interface Lines {
    /** The place of the last stack of each line but the last one */
    readonly ends: readonly number[];
    /** The lines that may move, in the order in which they do. A line that stood still is left out until something changes on it. */
    active: number[];
    /** The places from which stacks were taken and on which they came on since the last tick */
    taken: number[];
    entered: number[];
}

/**
 * One belt lane with the stacks on it, the first one the furthest downstream. Each tick every stack moves up to the one ahead,
 * and a new one comes on at the entry when there is room and the supply has made one. It is full at the start.
 */
export class BeltLane {
    /** Nothing comes on while the supply is stopped */
    is_stopped = false;
    readonly speed: number;
    readonly stack: number;
    readonly supply: number;
    /** The stacks that fit onto the lane */
    readonly most_stacks: number;
    private readonly drain: number;
    private readonly end: number;
    private readonly places: number[] = [];
    private readonly amounts: number[] = [];
    private readonly lines: Lines | null;
    /** What the supply has made and is not on the lane yet, and what the end can still take off */
    private supplied: number;
    private drainable: number;

    constructor({ speed, stack, supply, drain, length_tiles, line_ends }: LaneFacts) {
        this.speed = speed;
        this.stack = stack;
        this.supply = supply;
        this.drain = drain;
        this.end = Math.round(length_tiles * PARTS_PER_TILE);
        this.supplied = stack;
        this.drainable = stack;
        for (let place = this.end; place >= 0; place -= STACK_PARTS) {
            this.places.push(place);
            this.amounts.push(stack);
        }
        this.most_stacks = this.places.length;
        this.lines = line_ends && !drain
            ? { ends: line_ends.map(it => Math.round(it * PARTS_PER_TILE)), active: Array.from({ length: line_ends.length + 1 }, (_, line) => line_ends.length - line), taken: [], entered: [] }
            : null;
    }

    /** The ticks in which a stack passes */
    get stack_ticks(): number {
        return STACK_PARTS / this.speed;
    }

    /** One tick: the stacks move, and a new one may come on */
    step(): void {
        if (this.lines) this.moveLines(this.lines);
        else {
            if (this.drain) this.takeOffAtEnd();
            this.moveRange(0, this.places.length, this.end);
        }
        if (!this.is_stopped) this.supplyStack();
    }

    /** The furthest upstream of the stacks from `edge` up to and without `edge` less `length`, null where there is none */
    stackWithin(edge: number, length: number): number | null {
        const { places } = this;
        let low = 0, high = places.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (places[middle] > edge - length) low = middle + 1;
            else high = middle;
        }
        return low === 0 || places[low - 1] > edge ? null : low - 1;
    }

    amountOf(stack: number): number {
        return this.amounts[stack];
    }

    take(stack: number, amount: number): void {
        const taken = Math.min(this.amounts[stack], amount);
        if (this.lines && taken > 0) this.lines.taken.push(this.places[stack]);
        this.amounts[stack] -= taken;
        if (this.amounts[stack] > 0) return;
        this.places.splice(stack, 1);
        this.amounts.splice(stack, 1);
    }

    /** All that decides how the lane goes on, as a text */
    stateKey(): string {
        const { lines } = this;
        const of_lines = lines ? [lines.active, lines.taken, lines.entered].map(it => it.join(".")).join("/") : "";
        return `${this.is_stopped},${this.supplied.toFixed(4)},${this.drainable.toFixed(4)},${this.places.join(".")}/${this.amounts.join(".")}/${of_lines}`;
    }

    private takeOffAtEnd(): void {
        this.drainable = Math.min(this.drainable + this.drain, this.stack);
        while (this.places.length && this.places[0] >= this.end && this.drainable > 0) {
            this.drainable -= this.amounts[0];
            this.places.shift();
            this.amounts.shift();
        }
    }

    /** Moves the stacks from index `from` up to and without `to`, the first of them at most to `limit`. Whether one moved. */
    private moveRange(from: number, to: number, limit: number): boolean {
        const { places, speed } = this;
        let most = limit, has_moved = false;
        for (let stack = from; stack < to; stack++) {
            const next = Math.min(places[stack] + speed, most);
            if (next > places[stack]) {
                places[stack] = next;
                has_moved = true;
            }
            most = places[stack] - STACK_PARTS;
        }
        return has_moved;
    }

    private supplyStack(): void {
        const { places, stack } = this;
        this.supplied = Math.min(this.supplied + this.supply, stack);
        const last = places.length ? places[places.length - 1] : null;
        if (this.supplied < stack - SUPPLY_EPS || last !== null && last < STACK_PARTS) return;
        const place = last === null ? 0 : Math.min(last - STACK_PARTS, this.speed);
        places.push(place);
        this.amounts.push(stack);
        this.supplied -= stack;
        this.lines?.entered.push(place);
    }

    private lineOf({ ends }: Lines, place: number): number {
        let line = 0;
        while (line < ends.length && ends[line] < place) line++;
        return line;
    }

    /** Moves the lines one after the other, so that a stack can wait a tick at the end of a line */
    private moveLines(lines: Lines): void {
        const activate = (line: number) => {
            if (line >= 0 && !lines.active.includes(line)) lines.active.push(line);
        };
        for (const place of lines.taken.sort((a, b) => b - a)) {
            const line = this.lineOf(lines, place);
            activate(line);
            activate(line - 1);
        }
        for (const place of lines.entered) activate(this.lineOf(lines, place));
        lines.taken = [];
        lines.entered = [];

        const moved = new Set<number>(), arrived = new Map<number, number>();
        /** Moves a line, before it the one downstream of it */
        const move = (line: number): void => {
            moved.add(line);
            if (!moved.has(line + 1) && lines.active.includes(line + 1)) move(line + 1);
            const { places } = this, came = arrived.get(line) ?? 0;
            const first = places.findIndex(place => this.lineOf(lines, place) === line);
            let to = first;
            while (to >= 0 && to < places.length && this.lineOf(lines, places[to]) === line) to++;
            // the stacks that came from the line before in this tick have moved already
            to = Math.max(first, to - came);
            const has_moved = first >= 0 && this.moveRange(first, to, first > 0 && to > first ? places[first - 1] - STACK_PARTS : this.end);
            for (let stack = Math.max(0, first); stack < to; stack++) {
                const next = this.lineOf(lines, places[stack]);
                if (next === line) continue;
                arrived.set(next, (arrived.get(next) ?? 0) + 1);
                activate(next);
            }
            if (has_moved || came > 0) activate(line - 1);
            else lines.active = lines.active.filter(it => it !== line);
        };
        for (;;) {
            const next = lines.active.find(it => !moved.has(it));
            if (next === undefined) break;
            move(next);
        }
    }
}
