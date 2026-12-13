import type { JoinLayout, JoinLine, PutOn, TickInput } from "../../../../src/entities/belt/join/join-model";
import { GAP, SIDE_LOAD_POINT } from "../../../../src/entities/belt/join/join-rules";
import { compareRows, KeptCopy } from "./recording";

interface Line {
    spec: JoinLine;
    positions: number[];
    feeds?: Line;
    upstream?: Line;
    senders: Line[];
    side?: { receiver: Line; point: number };
}

const sort = (a: number, b: number) => a - b;

/** G2's straight paths and straight side loads at lower speeds. The production join model retains its turbo rules. */
export function replayTier(layout: JoinLayout, kept: KeptCopy, step: 8 | 16 | 24) {
    if ((layout.splitters?.length ?? 0) || kept.ends.length) throw new Error("Tier replay requires a fixed layout without splitters");
    const lines = new Map(layout.lines.map(spec => [spec.id, { spec, positions: [], senders: [] } as Line]));
    const at = (id: string): Line => {
        const line = lines.get(id);
        if (!line) throw new Error(`Tier replay is missing line ${id}`);
        return line;
    };
    for (const line of lines.values()) if (line.spec.feeds) {
        line.feeds = at(line.spec.feeds);
        if (line.feeds.upstream) throw new Error(`Multiple inline inputs to ${line.feeds.spec.id}`);
        line.feeds.upstream = line;
    }
    for (const load of layout.side_loads ?? []) {
        const sender = at(load.sender), receiver = at(load.receiver);
        if (sender.feeds || sender.side || sender.spec.end || load.entity !== "belt") throw new Error(`Unsupported tier side load at ${load.sender}`);
        sender.side = { receiver, point: SIDE_LOAD_POINT.belt[load.lane]! };
        receiver.senders.push(sender);
    }
    const order: Line[] = [], seen = new Set<Line>();
    function visit(line: Line): void {
        if (seen.has(line)) throw new Error(`Repeated tier line ${line.spec.id}`);
        seen.add(line);
        order.push(line);
        if (line.upstream) visit(line.upstream);
        line.senders.forEach(visit);
    }
    for (const line of lines.values()) if (line.spec.end) visit(line);
    if (order.length !== lines.size) throw new Error("A tier line does not reach an end");

    function put(line: Line, position: number): void {
        line.positions.push(position);
        line.positions.sort(sort);
    }

    function land(receiver: Line, point: number, position: number): boolean {
        let spot = point - step + position;
        const high = point + GAP - 1, low = spot - GAP;
        const near = [...receiver.positions];
        for (let line = receiver, offset = 0; line.upstream && offset <= high;) {
            offset += line.spec.length;
            line = line.upstream;
            near.push(...line.positions.map(p => p + offset));
        }
        for (let line = receiver, offset = 0; line.feeds && offset > low;) {
            line = line.feeds;
            offset -= line.spec.length;
            near.push(...line.positions.map(p => p + offset));
        }
        for (const p of near.sort(sort)) if (p > spot - GAP && (p <= spot || p <= point)) spot = p + GAP;
        if (spot > high) return false;
        let line = receiver;
        while (spot >= line.spec.length && line.upstream) {
            spot -= line.spec.length;
            line = line.upstream;
        }
        put(line, spot);
        return true;
    }

    function move(line: Line): void {
        if (line.positions.length === 0) return;
        const kept: number[] = [];
        let ahead = -Infinity;
        let offset = 0;
        for (let next = line.feeds; next; next = next.feeds) {
            offset -= next.spec.length;
            if (next.positions.length) {
                ahead = next.positions[next.positions.length - 1] + offset;
                break;
            }
        }
        for (const position of line.positions) {
            if (kept.length === 0 && position < step && line.side) {
                if (land(line.side.receiver, line.side.point, position)) continue;
                kept.push(0);
                ahead = 0;
                continue;
            }
            const next = Math.min(position, Math.max(position - step, ahead + GAP));
            if (line.spec.end === "loader" && next < step) continue;
            if (next < 0 && line.feeds) put(line.feeds, line.feeds.spec.length + next);
            else {
                ahead = Math.max(next, 0);
                kept.push(ahead);
            }
        }
        line.positions = kept;
    }

    function tick(input: TickInput): [string, number][] {
        const putAt = (time: PutOn["time"]) => {
            for (const drop of input.put_ons ?? []) if (drop.time === time) {
                const line = at(drop.line);
                if (drop.position < 0 || drop.position >= line.spec.length) throw new Error(`Tier put-on is outside ${drop.line}`);
                put(line, drop.position);
            }
        };
        putAt("before-movement");
        order.forEach(move);
        putAt("after-movement");
        return order.flatMap(line => line.positions.map((p): [string, number] => [line.spec.id, p]));
    }
    return compareRows(kept, tick);
}
