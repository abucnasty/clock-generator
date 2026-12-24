import { canonicalRate } from "./setpoint-rate";

// The pasted blueprint kept with a build: `pasted_build` of the configuration, and the `entity_number` of each row that
// stands for an entity of that blueprint. They say where the build came from, not what it is: no clock reads them.

type Fields = Record<string, unknown>;

const ROW_LISTS = ["machines", "inserters", "belts", "chests"] as const;

const isRecord = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

/** The configuration with `change` made to each row that can stand for an entity; the same object when no row changed */
export function changeEntityRows<T extends object>(config: T, change: (row: Fields) => Fields): T {
    const out: Fields = { ...config as Fields };
    let changed = false;
    const changeList = (holder: Fields, key: string): void => {
        const rows = holder[key];
        if (!Array.isArray(rows)) return;
        const next = rows.map((row: unknown) => isRecord(row) ? change(row) : row);
        if (next.every((row, index) => row === rows[index])) return;
        holder[key] = next;
        changed = true;
    };
    for (const key of ROW_LISTS) changeList(out, key);
    if (isRecord(out.drills)) {
        out.drills = { ...out.drills };
        changeList(out.drills as Fields, "configs");
    }
    return changed ? out as T : config;
}

export function withoutEntityNumber(row: Fields): Fields {
    if (!("entity_number" in row)) return row;
    const { entity_number: _entity_number, ...rest } = row;
    return rest;
}

/** The build alone, without the pasted blueprint and the rows' entity numbers; the same object when it has neither */
export function withoutPastedBuild<T extends object>(config: T): T {
    const build = changeEntityRows(config, withoutEntityNumber);
    if (!("pasted_build" in build)) return build;
    const { pasted_build: _pasted_build, ...rest } = build;
    return rest as T;
}

/** The one key of a build, for the page, the worker and the conversion of repeated copies: two configurations with the same key are the same build */
export function buildKeyOf(config: object): string {
    return JSON.stringify(withoutPastedBuild(canonicalRate(config)));
}
