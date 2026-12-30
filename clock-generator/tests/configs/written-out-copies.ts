import type { Config } from "../../src/config/schema";

/** A build of one copy written out `count` times beside each other, each copy with belts and chests of its own */
export function writtenOutCopies(one: Config, count: number): Config {
    const { machines, inserters, belts, chests = [] } = one;
    const most = (rows: readonly { id?: number }[]) => Math.max(0, ...rows.map(row => row.id!));
    const step = { machine: most(machines), belt: most(belts), chest: most(chests) };
    const copies = <T extends object>(rows: readonly T[], write: (row: T, copy: number) => T): T[] =>
        Array.from({ length: count }, (_, copy) => rows.map(row => write(structuredClone(row), copy))).flat();
    const end = <T extends { type: "machine" | "belt" | "chest"; id: number }>(it: T, copy: number): T => ({ ...it, id: it.id + copy * step[it.type] });
    return { ...structuredClone(one), setpoint: { ...one.setpoint, items_per_second: Number(one.setpoint.items_per_second) * count, copies: 1 },
        machines: copies(machines, (row, copy) => ({ ...row, id: row.id + copy * step.machine })),
        belts: copies(belts, (row, copy) => ({ ...row, id: row.id + copy * step.belt })),
        chests: copies(chests, (row, copy) => ({ ...row, id: row.id + copy * step.chest })),
        inserters: copies(inserters, (row, copy) => ({ ...row, source: end(row.source, copy), sink: end(row.sink, copy) }))
            .map((row, index) => ({ ...row, id: index + 1 })) };
}
