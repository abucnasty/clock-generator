import type {OutputBlockRecording} from "./recording";

export type Row = Record<string, number>;

/** A payout of a machine whose every tick is logged: what the output gained in the tick, and what paid */
export interface Payout {
    t: number;
    /** The craft came to its end in this tick, the bar was full in it, or both */
    by: "craft" | "bar" | "both";
    gained: Record<string, number>;
}

/** The rows of a case as objects by column */
export function rowsOf(recording: OutputBlockRecording, name: string): Row[] {
    const {columns} = recording.info.crafts.find(it => it.name === name)!;
    return recording.crafts[name].map(row => Object.fromEntries(columns.map((column, k) => [column, row[k]])));
}

/**
 * The payouts, read from the progress and the bar, not from the products: a craft that ended starts its progress again, a
 * bar that paid falls. `removed`: the products the script took out after each row, so a row shows only what its tick gave.
 */
export function payoutsOf(rows: Row[], products: string[], removed: string[]): Payout[] {
    const payouts: Payout[] = [];
    rows.slice(1).forEach((row, k) => {
        const before = rows[k];
        const craft = row.progress < before.progress, bar = row.bonus < before.bonus;
        const gained: Record<string, number> = Object.fromEntries(products.map(name =>
            [name, row[`out:${name}`] - (removed.includes(name) ? 0 : before[`out:${name}`])]).filter(([, count]) => count !== 0));
        if (craft || bar) payouts.push({t: row.t, by: craft && bar ? "both" : craft ? "craft" : "bar", gained});
        else if (Object.values(gained).some(count => count > 0)) throw new Error(`products without a payout at tick ${row.t}: ${JSON.stringify(gained)}`);
    });
    return payouts;
}
