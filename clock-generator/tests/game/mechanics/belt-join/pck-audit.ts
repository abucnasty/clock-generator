import { PCK_WARMUP, PckCopy } from "./pck-cases";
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

export function checkPckSetup(copy: PckCopy, own: JoinInfo["copies"][number], kept: KeptCopy, trace: InserterTrace[], lastTick: number): string[] {
    const issues: string[] = [];
    const check = (ok: boolean, message: string) => { if (!ok) issues.push(`${copy.name}: ${message}`); };
    check(own.built === copy.entities.length, `built ${own.built ?? 0} of ${copy.entities.length} entities`);
    const lengths = new Map(kept.lines);
    check(lengths.size === copy.layout.lines.length, `read ${lengths.size} of ${copy.layout.lines.length} transport lines`);
    for (const line of copy.layout.lines) {
        check(lengths.get(line.id) === line.length, `line_length ${line.id}: ${lengths.get(line.id)} (expected ${line.length})`);
    }
    for (const stream of copy.streams) {
        const read = own.streams.find(s => s.line === stream.line);
        check(read?.done[0] === stream.first, `first script insert on ${stream.line} at tick ${stream.first}`);
    }
    for (const arm of copy.inserters) {
        const read = own.inserters?.find(a => a.name === arm.name);
        const samples = trace.filter(row => row.inserter === arm.name);
        check(read?.pickup_target === arm.pickup, `${arm.name}: pickup_target should be ${arm.pickup}, read ${read?.pickup_target}`);
        const drop = arm.dropLine.split("/")[0];
        check(read?.drop_target === drop, `${arm.name}: drop_target should be ${drop}, read ${read?.drop_target}`);
        check(read?.quality === "legendary" && read.hand === arm.hand && (!arm.override || read.override === arm.override),
            `${arm.name}: expected legendary quality and target hand ${arm.hand}, read ${read?.quality}/${read?.hand}`);
        check(read?.unpowered_ticks.length === 0, `${arm.name}: power missing at ticks ${read?.unpowered_ticks.join(",")}`);
        const refillCount = Math.min(arm.periods ?? Infinity, Math.max(0, 1 + Math.floor((lastTick - arm.first) / arm.period)));
        check(read?.refills.length === refillCount && read.refills.every((refill, i) =>
            refill.t === arm.first + i * arm.period && refill.inserted === arm.swings * arm.hand && refill.inserted === refill.requested),
        `${arm.name}: expected ${refillCount} refills of ${arm.swings * arm.hand} items`);
        check(samples.length === lastTick + 1 && samples.every((row, i) =>
            row.t === i && Number.isInteger(row.status) && Number.isInteger(row.held_stack.count)),
        `${arm.name}: expected a complete status/held-stack trace`);
        check(samples.some(row => row.held_stack.count === arm.hand), `${arm.name}: full first pickup observed`);
        const first = kept.put_ons.find(([, line, , kind]) => line === arm.dropLine && kind === 1);
        check(first !== undefined && first[0] >= Math.max(PCK_WARMUP, arm.first) && first[0] <= lastTick,
            `${arm.name}: first drop on ${arm.dropLine} within ticks ${arm.first}–${lastTick}`);
    }
    if (copy.name === "pck-r085-loader-void-full") {
        const r085 = own.r085;
        check(r085?.loader_type === "input" && r085.loader_container === "8,4", "R085 loader type and attached chest");
        check(r085?.loader_filters.length === 0 && r085.chest_filters.length === 0, "R085 loader and chest filters");
        check(r085?.remove_unfiltered_items === true, "R085 chest voids unfiltered items");
        check(r085?.loader_line_lengths.join() === "128,128", "R085 loader line lengths");
        check(r085?.chest_item_counts.length === lastTick + 1 && r085.chest_item_counts.every(count => count === 0),
            "R085 chest count is zero at every sampled tick");
    }
    return issues;
}
