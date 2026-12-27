import type {LongRun} from "../../builds/productivity-module-80-chest-chain-long-run";

/** A long run with its rows turned to columns, in the order of `header.columns`: the same numbers in about a sixth of the compressed size */
export interface LongRunColumns extends Omit<LongRun, "rows"> {
    columns: number[][];
}

export function columnsOf({rows, ...rest}: LongRun): LongRunColumns {
    const width = rest.header.columns.length;
    if (rows.some(row => row.length !== width)) throw new Error(`A row does not hold the ${width} columns of the header`);
    return {...rest, columns: rest.header.columns.map((_, column) => rows.map(row => row[column]))};
}

export function longRunOf({columns, ...rest}: LongRunColumns): LongRun {
    return {...rest, rows: (columns[0] ?? []).map((_, tick) => columns.map(column => column[tick]))};
}
