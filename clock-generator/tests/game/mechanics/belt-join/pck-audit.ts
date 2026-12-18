import { TUNNEL_LINE_LENGTH_A_TILE } from "../../../../src/entities/belt/join/join-rules";
import { PCK_WARMUP, type PckCopy } from "./pck-cases";
import type { JoinInfo, KeptCopy } from "./recording";

export interface InserterTrace {
    t: number;
    copy: string;
    inserter: string;
    held_stack: { count: number };
    status: number;
    status_name: string;
    supply: number;
}

function unusedExitLines(copy: PckCopy): string[] {
    const lines: string[] = [];
    for (const entity of copy.entities) {
        if (entity.type !== "output" || !entity.name.endsWith("underground-belt")) continue;
        const tile = `${Math.floor(entity.x)},${Math.floor(entity.y)}`;
        lines.push(`${tile}/3`, `${tile}/4`);
    }
    return lines;
}

/** Factorio 2.1.24 reports two additional, unused lines on each underground exit. */
export function expectedRecordedLines(copy: PckCopy): Map<string, number> {
    const lengths = new Map(copy.layout.lines.map(line => [line.id, line.length]));
    for (const line of unusedExitLines(copy)) lengths.set(line, TUNNEL_LINE_LENGTH_A_TILE);
    return lengths;
}

export function checkPckSetup(copy: PckCopy, own: JoinInfo["copies"][number], kept: KeptCopy, trace: InserterTrace[], last_tick: number): string[] {
    const issues: string[] = [];
    const check = (ok: boolean, message: string) => { if (!ok) issues.push(`${copy.name}: ${message}`); };
    check(own.built === copy.entities.length, `built ${own.built ?? 0} of ${copy.entities.length} entities`);
    const lengths = new Map(kept.lines);
    const expected = expectedRecordedLines(copy);
    check(kept.lines.length === expected.size, `read ${kept.lines.length} of ${expected.size} transport lines`);
    for (const [line, length] of expected) {
        check(lengths.get(line) === length, `line_length ${line}: ${lengths.get(line)} (expected ${length})`);
    }
    const unused = new Set(unusedExitLines(copy));
    for (const [index, [line]] of kept.lines.entries()) {
        if (!unused.has(line)) continue;
        const tick = kept.rows.findIndex(row => row.some(([line_index]) => line_index === index));
        check(tick === -1, `unused exit line ${line} contains a stack at tick ${tick}`);
    }
    for (const stream of copy.streams) {
        const read = own.streams.find(s => s.line === stream.line);
        check(read?.done[0] === stream.first, `first script insert on ${stream.line} at tick ${stream.first}`);
    }
    for (const arm of copy.inserters) {
        const read = own.inserters?.find(a => a.name === arm.name);
        const samples = trace.filter(row => row.inserter === arm.name);
        check(read?.pickup_target === arm.pickup, `${arm.name}: pickup_target should be ${arm.pickup}, read ${read?.pickup_target}`);
        const drop = arm.drop_line.split("/")[0];
        check(read?.drop_target === drop, `${arm.name}: drop_target should be ${drop}, read ${read?.drop_target}`);
        check(read?.quality === "legendary" && read.hand === arm.hand && (!arm.override || read.override === arm.override),
            `${arm.name}: expected legendary quality and target hand ${arm.hand}, read ${read?.quality}/${read?.hand}`);
        check(read?.unpowered_ticks.length === 0, `${arm.name}: power missing at ticks ${read?.unpowered_ticks.join(",")}`);
        const refill_count = Math.min(arm.periods ?? Infinity, Math.max(0, 1 + Math.floor((last_tick - arm.first) / arm.period)));
        check(read?.refills.length === refill_count && read.refills.every((refill, i) =>
            refill.t === arm.first + i * arm.period && refill.inserted === arm.swings * arm.hand && refill.inserted === refill.requested),
        `${arm.name}: expected ${refill_count} refills of ${arm.swings * arm.hand} items`);
        check(samples.length === last_tick + 1 && samples.every((row, i) =>
            row.t === i && Number.isInteger(row.status) && Number.isInteger(row.held_stack.count)),
        `${arm.name}: expected a complete status/held-stack trace`);
        check(samples.some(row => row.held_stack.count === arm.hand), `${arm.name}: full first pickup observed`);
        const first = kept.put_ons.find(([, line, , kind]) => line === arm.drop_line && kind === 1);
        check(first !== undefined && first[0] >= Math.max(PCK_WARMUP, arm.first) && first[0] <= last_tick,
            `${arm.name}: first drop on ${arm.drop_line} within ticks ${arm.first}–${last_tick}`);
    }
    if (copy.name === "pck-r085-loader-void-full") {
        const r085 = own.r085;
        check(r085?.loader_type === "input" && r085.loader_container === "8,4", "R085 loader type and attached chest");
        check(r085?.loader_filters.length === 0 && r085.chest_filters.length === 0, "R085 loader and chest filters");
        check(r085?.remove_unfiltered_items === true, "R085 chest voids unfiltered items");
        check(r085?.loader_line_lengths.join() === "128,128", "R085 loader line lengths");
        check(r085?.chest_item_counts.length === last_tick + 1 && r085.chest_item_counts.every(count => count === 0),
            "R085 chest count is zero at every sampled tick");
    }
    return issues;
}
