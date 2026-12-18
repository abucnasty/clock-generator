import type { Config, ConversionEntityKind, RepeatedUnitConversionPlan } from 'clock-generator/browser';
import { remapSplitterFeeds } from 'clock-generator/light';
import { sanitizePickupPathPositions, type ConfigFormData, type GroundInserterNote } from './formData';
import { formDataToConfig } from './configMapping';
import { configKeyOf } from '../resultsStaleness';

const kinds: ConversionEntityKind[] = ['machines', 'inserters', 'belts', 'chests', 'drills'];
type Row = { id?: number };
function rows(config: Config): Record<ConversionEntityKind, Row[]> {
    return { machines: config.machines, inserters: config.inserters, belts: config.belts,
        chests: config.chests ?? [], drills: config.drills?.configs ?? [] };
}
function sameRecords(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.prototype.hasOwnProperty.call(b, key)
        && sameRecords((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}
/** Keep notes for the entities retained by the plan, with their resulting row numbers. */
export function remapGroundInserters<Row extends GroundInserterNote>(rows: readonly Row[] | undefined,
    resultId: (list: ConversionEntityKind, id: number) => number | undefined): Row[] | undefined {
    const retained = rows?.flatMap(row => {
        if (row.connected === undefined) return [row];
        const { list, id } = row.connected;
        const next = resultId(list, id);
        return next === undefined ? [] : [{ ...row, connected: { list, id: next } }];
    });
    return retained?.length ? retained : undefined;
}

/** Apply only the canonical source-index map, retaining actual form rows and UI identity. */
export function applyRepeatedUnitConversion(form: ConfigFormData, plan: RepeatedUnitConversionPlan): ConfigFormData | null {
    const source = formDataToConfig(form);
    if (plan.source_config_key !== configKeyOf(source) || plan.copies !== plan.candidate.setpoint.copies
        || plan.previous_copies !== source.setpoint.copies || !Number.isInteger(plan.multiplicity) || plan.multiplicity <= 1) return null;
    const source_rows = rows(source), candidate_rows = rows(plan.candidate);
    const maps = {} as Record<ConversionEntityKind, Map<number, number>>;
    for (const kind of kinds) {
        const retained = plan.retained[kind];
        if (!Array.isArray(retained) || retained.length !== candidate_rows[kind].length) return null;
        maps[kind] = new Map();
        let previous_index = -1;
        for (const [index, entry] of retained.entries()) {
            const row = source_rows[kind][entry.source_index];
            if (!row || !Number.isInteger(entry.source_index) || entry.source_index <= previous_index
                || entry.source_id !== row.id || entry.result_id !== index + 1
                || Object.prototype.hasOwnProperty.call(entry, 'source_id') !== Object.prototype.hasOwnProperty.call(row, 'id')) return null;
            const source_id = row.id ?? entry.source_index + 1;
            if (maps[kind].has(source_id)) return null;
            maps[kind].set(source_id, entry.result_id);
            previous_index = entry.source_index;
        }
    }
    const idOf = (kind: ConversionEntityKind, id: number): number => {
        const result = maps[kind].get(id);
        if (result === undefined) throw new Error('Incomplete conversion reference map');
        return result;
    };
    const endpoint = <T extends { type: 'machine' | 'belt' | 'chest'; id: number }>(end: T): T => ({
        ...end, id: idOf(end.type === 'machine' ? 'machines' : end.type === 'belt' ? 'belts' : 'chests', end.id),
    });
    try {
        const next = sanitizePickupPathPositions({
            ...form,
            ...(form._ground_inserters && { _ground_inserters: remapGroundInserters(form._ground_inserters, (list, id) => maps[list].get(id)) }),
            setpoint: withCopyOffset({ ...form.setpoint, copies: plan.copies }, plan.candidate.setpoint.copy_offset),
            machines: plan.retained.machines.map(it => ({ ...form.machines[it.source_index], id: it.result_id })),
            inserters: plan.retained.inserters.map(it => {
                const row = form.inserters[it.source_index];
                const source = remapSplitterFeeds(endpoint(row.source), (kind, id) => maps[kind].get(id));
                return { ...row, id: it.result_id, source, sink: endpoint(row.sink) };
            }),
            belts: plan.retained.belts.map(it => ({ ...form.belts[it.source_index], id: it.result_id })),
            chests: plan.retained.chests.map(it => ({ ...form.chests[it.source_index], id: it.result_id })),
            ...(form.drills && { drills: { ...form.drills, configs: plan.retained.drills.map(it => {
                const row = form.drills!.configs[it.source_index];
                return { ...row, id: it.result_id, target: { ...row.target, id: idOf('machines', row.target.id) } };
            }) } }),
        });
        // This verifies all candidate rows, references, globals, target and field presence as exported.
        const exported = formDataToConfig(next);
        return sameRecords(exported, plan.candidate) && configKeyOf(exported) === configKeyOf(plan.candidate) ? next : null;
    } catch {
        return null;
    }
}

/** The target with the gap between copies the conversion read from their places, or without the one it could not carry over */
function withCopyOffset(target: ConfigFormData['setpoint'], offset: ConfigFormData['setpoint']['copy_offset']): ConfigFormData['setpoint'] {
    const next = { ...target };
    delete next.copy_offset;
    return offset === undefined ? next : { ...next, copy_offset: offset };
}
