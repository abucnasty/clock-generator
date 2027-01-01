import type { EntitySelection, SelectorEntityType } from '@/utils/entitySelector';
import type { ConfigFormData } from '@/utils/configForm/formData';
import type { ResultDetail } from '@/features/results/selection';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { CATEGORY_COLORS, DRILL_STATUS_COLORS, INSERTER_STATUS_COLORS, MACHINE_STATUS_COLORS } from '@/components/colors';
import { validInspection, type TimelineInspection } from '@/utils/timelineInspection';

// a view saved before the clocks were a list keeps `comparison` (the table's columns and fold) and the section
// 'comparison-open': both are dropped as unknown, so the page opens with the list and the compare table closed
const SECTIONS = ['advanced', 'transfer-plan', 'insights-build', 'model-assumptions'];

/** Only these real disclosures may be stored. Entity/insight keys are further checked against the loaded build. */
export function knownSection(key: string): boolean {
    return SECTIONS.includes(key) || /^machine-facts:[1-9]\d{0,5}$/.test(key) || /^insight:[a-zA-Z0-9_-]{1,100}$/.test(key);
}

export type DetailsTab = 'insights' | 'fuel' | 'blueprint';
export type BuildAnchor = 'configure' | 'target' | 'build' | 'advanced' | 'results' | 'selected-clock' | 'comparison' | 'clock-context' | 'details' | 'developer';
interface BuildEntitySelection extends EntitySelection { signature: string }
export interface TimelineViewContext {
    inspection?: TimelineInspection;
    viewMode: 'simplified' | 'detailed';
    sortMode: 'byType' | 'byRelationship';
    filters: { machine: boolean; inserter: boolean; drill: boolean };
    statuses: { machine: string[]; inserter: string[]; drill: string[]; categories: string[] };
}
export interface BuildViewContext {
    version: 1;
    view: 'configure' | 'results';
    configView: 'list' | 'diagram' | 'layout';
    resultDetail: ResultDetail;
    detailsTab: DetailsTab;
    sections: Record<string, boolean>;
    wakeAsTable: boolean;
    diagramDetailed: boolean;
    timeline: TimelineViewContext;
    entity: BuildEntitySelection | null;
    entityConfigKey: string | null;
    position: Partial<Record<'configure' | 'results', { anchor: BuildAnchor; offset: number }>>;
}
const ANCHORS: BuildAnchor[] = ['configure', 'target', 'build', 'advanced', 'results', 'selected-clock', 'comparison', 'clock-context', 'details', 'developer'];
const KINDS: SelectorEntityType[] = ['machine', 'inserter', 'belt', 'chest', 'drill'];
const MAX_OFFSET = 4000;
const MAX_TEXT = 2_000_000;
export function defaultBuildViewContext(): BuildViewContext {
    return { version: 1, view: 'configure', configView: 'list', resultDetail: 'timeline', detailsTab: 'insights', sections: {},
        wakeAsTable: false, diagramDetailed: true,
        timeline: { viewMode: 'simplified', sortMode: 'byType', filters: { machine: true, inserter: true, drill: true },
            statuses: { machine: Object.keys(MACHINE_STATUS_COLORS), inserter: Object.keys(INSERTER_STATUS_COLORS), drill: Object.keys(DRILL_STATUS_COLORS), categories: Object.keys(CATEGORY_COLORS) } },
        entity: null, entityConfigKey: null, position: {} };
}
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const bool = (value: unknown, fallback: boolean) => typeof value === 'boolean' ? value : fallback;
const oneOf = <T extends string>(value: unknown, values: readonly T[], fallback: T): T => values.includes(value as T) ? value as T : fallback;
const text = (value: unknown): value is string => typeof value === 'string' && value.length <= MAX_TEXT;
function validateBuildViewContext(value: unknown): BuildViewContext {
    const d = defaultBuildViewContext();
    const v = record(value);
    if (v.version !== 1) return d;
    const entity = record(v.entity), timeline = record(v.timeline);
    const filters = record(timeline.filters), statuses = record(timeline.statuses);
    const allowed = { machine: MACHINE_STATUS_COLORS, inserter: INSERTER_STATUS_COLORS, drill: DRILL_STATUS_COLORS, categories: CATEGORY_COLORS };
    for (const key of Object.keys(d.timeline.statuses) as (keyof typeof allowed)[]) {
        if (Array.isArray(statuses[key])) d.timeline.statuses[key] = [...new Set((statuses[key] as unknown[]).filter((status): status is string => typeof status === 'string' && Object.hasOwn(allowed[key], status)))];
    }
    const sections: Record<string, boolean> = {};
    for (const [key, open] of Object.entries(record(v.sections)).slice(0, 500)) if (knownSection(key) && typeof open === 'boolean') sections[key] = open;
    const position: BuildViewContext['position'] = {};
    for (const view of ['configure', 'results'] as const) {
        const p = record(record(v.position)[view]);
        if (ANCHORS.includes(p.anchor as BuildAnchor) && typeof p.offset === 'number' && Number.isFinite(p.offset)) position[view] = { anchor: p.anchor as BuildAnchor, offset: Math.max(-MAX_OFFSET, Math.min(MAX_OFFSET, p.offset)) };
    }
    // Installation now opens on demand; old Install/blueprint destinations return to Timeline.
    const result_detail = v.resultDetail === 'wake' || v.resultDetail === 'install' ? 'timeline'
        : v.resultDetail === 'why' && v.detailsTab === 'blueprint' ? 'timeline'
        : v.resultDetail === 'why' ? 'overview'
        : oneOf(v.resultDetail, ['overview', 'diagnostics', 'timeline'], d.resultDetail);
    return { ...d, view: oneOf(v.view, ['configure', 'results'], d.view), configView: oneOf(v.configView, ['list', 'diagram', 'layout'], d.configView),
        resultDetail: result_detail, detailsTab: oneOf(v.detailsTab, ['insights', 'fuel', 'blueprint'], d.detailsTab), sections,
        wakeAsTable: bool(v.wakeAsTable, false), diagramDetailed: bool(v.diagramDetailed, true),
        timeline: { ...d.timeline, ...(timeline.inspection ? { inspection: validInspection(timeline.inspection) } : {}), viewMode: oneOf(timeline.viewMode, ['simplified', 'detailed'], 'simplified'), sortMode: oneOf(timeline.sortMode, ['byType', 'byRelationship'], 'byType'),
            filters: { machine: bool(filters.machine, true), inserter: bool(filters.inserter, true), drill: bool(filters.drill, true) } },
        entity: KINDS.includes(entity.kind as SelectorEntityType) && Number.isSafeInteger(entity.id) && (entity.id as number) > 0 && text(entity.signature)
            ? { kind: entity.kind as SelectorEntityType, id: entity.id as number, signature: entity.signature } : null,
        entityConfigKey: text(v.entityConfigKey) ? v.entityConfigKey : null, position };
}
export const contextKeyOf = (build_id: string) => `clock-generator-view-context:${build_id}`;
export function readBuildViewContext(storage: Pick<Storage, 'getItem'> | null, build_id: string, first_view: BuildViewContext['configView'] = 'list'): BuildViewContext {
    const first = { ...defaultBuildViewContext(), configView: first_view };
    try { const saved = storage?.getItem(contextKeyOf(build_id)); return saved && saved.length <= MAX_TEXT ? validateBuildViewContext(JSON.parse(saved)) : first; }
    catch { return first; }
}
export function writeBuildViewContext(storage: Pick<Storage, 'setItem'> | null, build_id: string, value: BuildViewContext): void {
    try { storage?.setItem(contextKeyOf(build_id), JSON.stringify(validateBuildViewContext(value))); } catch { /* Navigation still works when storage is blocked/full. */ }
}
export function removeBuildViewContext(storage: Pick<Storage, 'removeItem'> | null, build_id: string): void {
    try { storage?.removeItem(contextKeyOf(build_id)); } catch { /* Storage is optional. */ }
}
function entityOf(form: ConfigFormData, kind: SelectorEntityType, id: number) {
    const entities = kind === 'machine' ? form.machines : kind === 'inserter' ? form.inserters : kind === 'belt' ? form.belts : kind === 'chest' ? form.chests : form.drills?.configs ?? [];
    return entities.find(entity => entity.id === id);
}
/** Canonical entity signature, excluding the regenerated UI identity. */
function canonical(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonical);
    if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => key !== '_uuid').sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
    return value;
}
export function selectBuildEntity(form: ConfigFormData, selection: EntitySelection | null): BuildEntitySelection | null {
    const entity = selection && entityOf(form, selection.kind, selection.id);
    return entity && selection ? { ...selection, signature: JSON.stringify(canonical(entity)) } : null;
}
export function restoreBuildViewContext(value: BuildViewContext, form: ConfigFormData, has_results: boolean, has_fuel: boolean, insight_ids: readonly string[] = []): BuildViewContext {
    const identity_matches = value.entityConfigKey === serializeConfig(form);
    const current = value.entity && selectBuildEntity(form, value.entity);
    return { ...value, view: value.view === 'results' && has_results ? 'results' : 'configure', detailsTab: value.detailsTab === 'fuel' && !has_fuel ? 'insights' : value.detailsTab,
        entity: identity_matches && current?.signature === value.entity?.signature ? current : null,
        position: identity_matches ? value.position : {},
        sections: Object.fromEntries(Object.entries(value.sections).filter(([key]) => key.startsWith('machine-facts:') ? identity_matches && form.machines.some(machine => key === `machine-facts:${machine.id}`) : !key.startsWith('insight:') || insight_ids.includes(key.slice('insight:'.length)))) };
}
