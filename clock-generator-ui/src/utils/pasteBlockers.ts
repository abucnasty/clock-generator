import { entityLabel, isItemRef, itemLabel as defaultItemLabel, type ItemRef } from 'clock-generator/light';
import type { ImportBuild, RepeatedUnitConversionPlan } from 'clock-generator/browser';
import type { PastedBlueprint } from '../worker/types';
import type { NamedEntity } from './entityMentions';
import { chestLabel } from './entityLabel';
import { BLUEPRINT_FAILED_PROMPT, entitiesByNumber, IMPORT_CAUSE_WORDS, pasteCauseName } from './blueprintPaste';

/** A reason Import stays off, in its words; `progress` where it is a wait, not a fault */
interface ImportCause {
    code: 'failed' | 'circuit-recipe' | 'requester' | 'silo' | 'unsourced-chest' | ImportBuild['paste_causes'][number]['code'] | 'questions' | 'lane-rate' | 'product' | 'asking' | 'geometry' | 'crossings' | 'setpoint' | 'nothing';
    text: string;
    progress: boolean;
    /** The entity of the paste that the words name */
    names?: readonly NamedEntity[];
}

/** What decides whether a paste can be imported: the preview of what Import would apply, and the state of the paste */
export interface PasteState {
    preview: { counts: readonly { replacing: boolean; incoming: number }[]; crossings: readonly unknown[]; geometry_problem: string | null };
    /** The setpoint row is checked and has a setpoint to write */
    writes_setpoint: boolean;
    /** A pasted blueprint's state; null for any other paste */
    blueprint: {
        questions: number;
        failed: boolean;
        asking: boolean;
        missing_circuit_recipes?: readonly number[];
        requester_blockers?: ImportBuild['requester_blockers'];
        silo_blockers?: ImportBuild['silo_blockers'];
        unsourced_chests?: ImportBuild['unsourced_chests'];
        paste_causes?: ImportBuild['paste_causes'];
        choosing_product?: 'section' | 'blueprint';
        /** The number the picture shows for an entity of the paste, which the words call it by (`pictureNumberOf`) */
        pictureNumber?: (entity_number: number) => number;
        /** Display name of a container entity in the paste */
        chestName?: (entity_number: number) => string;
        /** Display name of a placed source entity in the paste */
        sourceName?: (entity_number: number) => string;
    } | null;
    itemLabel?: (item: string | ItemRef) => string;
    /** The crossings of this preview are acknowledged */
    acknowledged: boolean;
    /** The setpoint row's field that holds an entry it does not pass on: a bad rate or count, kept in sight with its problem */
    setpoint_draft?: 'rate' | 'copies' | null;
    /** What is wrong with the precision of the setpoint Import writes, at its own Copies; null when it is exact */
    setpoint_precision?: string | null;
    /**
     * The lane rate fields (export or supply) that hold an entry they do not pass on, kept with its problem. Count only fields
     * whose question is not already open: an open question is counted in `blueprint.questions`.
     */
    lane_rate_drafts?: number;
}

/**
 * Why a paste cannot be imported yet, in the order the dialog lists them; none where Import can apply it. The dialog's
 * button, its handler and what it draws all read this one list.
 */
export function pasteBlockers({ preview, writes_setpoint, blueprint, acknowledged, itemLabel = item => isItemRef(item) ? defaultItemLabel(item) : item, setpoint_draft = null, setpoint_precision = null, lane_rate_drafts = 0 }: PasteState): ImportCause[] {
    const causes: ImportCause[] = [];
    const shown = blueprint?.pictureNumber ?? (number => number);
    if (blueprint?.failed) causes.push({ code: 'failed', text: BLUEPRINT_FAILED_PROMPT.text, progress: false });
    for (const number of blueprint?.missing_circuit_recipes ?? []) {
        causes.push({ code: 'circuit-recipe', text: IMPORT_CAUSE_WORDS.missingCircuitRecipe(shown(number)), progress: false, names: [{ name: entityLabel('machine', shown(number)), entity: { entity_number: number } }] });
    }
    for (const blocker of blueprint?.requester_blockers ?? []) {
        causes.push({ code: 'requester', text: IMPORT_CAUSE_WORDS.requester({ ...blocker, entity_number: shown(blocker.entity_number) }, itemLabel), progress: false });
    }
    for (const { entity_number } of blueprint?.silo_blockers ?? []) {
        const name = chestLabel({ id: shown(entity_number), type: 'rocket-silo' });
        causes.push({ code: 'silo', text: IMPORT_CAUSE_WORDS.automaticSilo(name), progress: false, names: [{ name, entity: { entity_number } }] });
    }
    for (const { entity_number, kind, reason, source_entity } of blueprint?.unsourced_chests ?? []) {
        const name = blueprint?.chestName?.(entity_number) ?? chestLabel({ id: shown(entity_number) });
        const source_name = source_entity === undefined ? undefined : blueprint?.sourceName?.(source_entity);
        causes.push({ code: 'unsourced-chest', text: IMPORT_CAUSE_WORDS.unsourcedChest(name, kind, reason, source_name), progress: false, names: [{ name, entity: { entity_number } }] });
    }
    for (const cause of blueprint?.paste_causes ?? []) {
        const said = { ...cause, entity_number: shown(cause.entity_number) };
        causes.push({ code: cause.code, text: IMPORT_CAUSE_WORDS.paste(said, itemLabel), progress: false,
            names: [{ name: pasteCauseName(said), entity: { entity_number: cause.entity_number } }] });
    }
    if (blueprint !== null && blueprint.questions > 0) causes.push({ code: 'questions', text: IMPORT_CAUSE_WORDS.questions(blueprint.questions), progress: false });
    if (lane_rate_drafts > 0) causes.push({ code: 'lane-rate', text: `Correct the rate of ${lane_rate_drafts} ${lane_rate_drafts === 1 ? 'lane' : 'lanes'}.`, progress: false });
    if (blueprint?.choosing_product) causes.push({ code: 'product', text: blueprint.choosing_product === 'section' ? IMPORT_CAUSE_WORDS.sectionProduct : IMPORT_CAUSE_WORDS.product, progress: false });
    if (blueprint?.asking) causes.push({ code: 'asking', text: IMPORT_CAUSE_WORDS.asking, progress: true });
    if (preview.geometry_problem) causes.push({ code: 'geometry', text: preview.geometry_problem, progress: false });
    if (preview.crossings.length > 0 && !acknowledged) causes.push({ code: 'crossings', text: IMPORT_CAUSE_WORDS.crossings, progress: false });
    if (writes_setpoint && setpoint_draft) causes.push({ code: 'setpoint', text: `Correct the setpoint's ${setpoint_draft}.`, progress: false });
    if (writes_setpoint && setpoint_precision) causes.push({ code: 'setpoint', text: setpoint_precision, progress: false });
    // an import that writes no pasted row never empties a list, also where it writes a setpoint
    const writes_rows = preview.counts.some(row => row.replacing && row.incoming > 0);
    const empties = preview.counts.some(row => row.replacing && row.incoming === 0);
    if (!writes_rows && (!writes_setpoint || empties)) causes.push({ code: 'nothing', text: IMPORT_CAUSE_WORDS.nothing, progress: false });
    return causes;
}

type Rows = Pick<PastedBlueprint, keyof RepeatedUnitConversionPlan['retained']>;
type RepeatView = { plan: RepeatedUnitConversionPlan; source: Rows; result: Rows };

/** Match every candidate row to its source row, then identify that row in the pasted geometry. */
function mappedRows(pasted: PastedBlueprint, { plan, source, result }: RepeatView): Set<string> | null {
    const lists = ['machines', 'drills', 'inserters', 'belts', 'chests'] as const;
    const row_keys = new Set(pasted.entities.flatMap(({ row }) => row ? [`${row.list}:${row.id}`] : []));
    const kept = new Set<string>();
    for (const list of lists) {
        const entries = new Map(plan.retained[list].map(entry => [entry.resultId, entry]));
        if (entries.size !== result[list].length || entries.size !== plan.retained[list].length) return null;
        for (const { id } of result[list]) {
            if (id === undefined) return null;
            const entry = entries.get(id);
            if (entry === undefined) return null;
            const original = source[list][entry.sourceIndex]?.id;
            if (original === undefined || (entry.sourceId !== undefined && entry.sourceId !== original)) return null;
            const key = `${list}:${original}`;
            if (!row_keys.has(key) || kept.has(key)) return null;
            kept.add(key);
        }
    }
    return kept;
}

/** A cut can clear whole-paste causes only with original-entity evidence of exclusion. */
export function selectedPasteCauses(pasted: PastedBlueprint, repeat: RepeatView | null): ImportBuild['paste_causes'] {
    const causes = (pasted.whole ?? pasted).paste_causes ?? [];
    const has_cut = pasted.selection !== null && pasted.whole !== null;
    if (causes.length === 0 || (!has_cut && repeat === null)) return causes;
    const kept_rows = repeat === null ? null : mappedRows(pasted, repeat);
    if (repeat !== null && kept_rows === null) return causes;
    const retained = entitiesByNumber(pasted.entities);
    const keepsEntity = (number: number) => {
        const entity = retained.get(number);
        if (entity === undefined) return !has_cut;
        return kept_rows === null || entity.row === undefined || kept_rows.has(`${entity.row.list}:${entity.row.id}`);
    };
    return causes.filter(cause => {
        if (cause.code === 'unknown-recipe') {
            return cause.unresolved.length > 0 || [cause.entity_number, ...cause.dependencies].some(keepsEntity);
        }
        if (cause.code === 'mixed-quality-lane') return cause.pieces.some(keepsEntity);
        return keepsEntity(cause.entity_number);
    });
}
