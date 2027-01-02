import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IMPORT_LISTS, isItemRef, modeledFluidProducts, outputLinesAtSetpoint, sameItem, Option, entityLabel,
    type ImportSelections, type ImportList, type ItemRef } from 'clock-generator/light';
import type { Config, ImportNote, PasteRefusal, RefusedRows, RepeatedUnitConversionPlan, RepeatedUnitSource } from 'clock-generator/browser';
import { FLUIDS } from '@/utils/fluids';
import { ratePrecisionProblem } from '@/utils/ratePrecision';
import { useConfigSnapshot } from '@/hooks/useConfigSnapshot';
import type { ConfigFormData, GroundInserterNote } from '@/utils/configForm/formData';
import { applyPaste, pastePreview, replacesWholeBuild, type PasteReferenceWarning } from '@/utils/pastePreview';
import { askEngine } from '@/worker/engineClient';
import { planUnitOutline, usePlanAs, usePlanStructure } from './planAsState';
import { unresolvedCount } from '@/utils/importSessionModel';
import { researchForPlan } from '@/utils/importReduction';
import { formDataToConfig, withMachineValues } from '@/utils/configForm/configMapping';
import { remapGroundInserters } from '@/utils/configForm/repeatedUnitConversion';
import { namesOfEnds, namesOfRefusal, type NamedEntity } from '@/utils/entityMentions';
import { chestLabel, nameInSentence } from '@/utils/entityLabel';
import { pictureOf } from '@/utils/questionLayoutFeed';
import { PASTE_INTO_LAYOUT } from '@/utils/wayIn';
import { lineUnderHand, pictureNumberOf, toEntityNumber, type MessageEntity } from '@/utils/selectionIds';
import { entityName, leftOutLine, noteText } from '@/utils/blueprintPaste';
import { pasteBlockers, selectedPasteCauses, type PasteState } from '@/utils/pasteBlockers';
import { configKeyOf } from '@/utils/resultsStaleness';
import { freshImportSelections, hasCurrentProduct, hasTypedValues, heldSetpoint, machineNumbersOf, mergedOverrides, overridesInEveryCopy, sameUnits, withCandidateBuild, withUnitOverrides, type BlueprintSession, type MachineOverrides, type PendingImport } from './pendingImport';

/** Nothing typed: one value for the memo of a session without typed values, so that its identity holds */
const NOTHING_TYPED: MachineOverrides = {};

interface UseImportPreviewStateArgs {
    current_form: ConfigFormData;
    current_target: ConfigFormData['setpoint'];
    item_names: string[];
    itemLabel: (item: string | ItemRef) => string;
}

export function useImportPreviewState({ current_form, current_target, item_names, itemLabel }: UseImportPreviewStateArgs) {
    // State for the import confirmation modal
    const [pending_import, setPendingImport] = useState<PendingImport | null>(null);
    const [import_selections, setImportSelections] = useState<ImportSelections>(freshImportSelections);
    // the paste setpoint row's field that holds a bad entry; Import stays off while it does
    const [setpoint_draft, setSetpointDraft] = useState<'rate' | 'copies' | null>(null);
    // the lane rate fields whose kept entry keeps Import off (the blueprint dialog's editor counts them)
    const [lane_rate_drafts, setLaneRateDrafts] = useState(0);
    // the unit plan chosen for this exact preview, and the values typed over its machines, by the entity number of the pasted machine each keeps
    const [planned, setPlanned] = useState<{ source: PendingImport; plan: RepeatedUnitConversionPlan; overrides: MachineOverrides } | null>(null);

    // Consent belongs to this exact preview. Identity checks invalidate it in the same render as any change.
    const [acknowledged, setAcknowledged] = useState<{
        incoming: PendingImport; current: ConfigFormData; selections: ImportSelections;
    } | null>(null);
    const preview = pending_import ? pastePreview(current_form, pending_import, import_selections) : null;
    const blueprint = pending_import?.blueprint;
    const pasted = blueprint?.pasted;
    const product_mode = blueprint?.product !== undefined;
    const section_product_mode = product_mode && blueprint.selection.length > 0;
    const current_product = blueprint !== undefined && hasCurrentProduct(blueprint);
    const writes_target = current_product || import_selections.target;
    const prospective_inserters = pending_import && preview?.counts.find(row => row.category === 'inserters')?.replacing ? pending_import.inserters : current_form.inserters;
    const prospective_machines = pending_import && preview?.counts.find(row => row.category === 'machines')?.replacing ? pending_import.machines : current_form.machines;
    // a ticked row with no item is written too: it clears the setpoint of the open build
    const prospective_target = (writes_target ? pending_import?.fill?.values ?? blueprint?.setpoint : undefined) ?? current_target;
    const acknowledged_current = acknowledged?.incoming === pending_import && acknowledged?.current === current_form
        && acknowledged?.selections === import_selections;
    if (acknowledged && !acknowledged_current) setAcknowledged(null);
    // the last ask of a pasted blueprint is out: the preview still holds the answer of the ask before it
    const [blueprint_ask_out, setBlueprintAskOut] = useState(false);
    // the dialog's session and setpoint tick as they are now, for an answer that comes in after the user changed them
    const live_blueprint_ref = useRef<{ session: BlueprintSession | undefined; ticked: boolean }>({ session: undefined, ticked: false });
    useEffect(() => {
        live_blueprint_ref.current = { session: blueprint, ticked: import_selections.target };
    }, [blueprint, import_selections.target]);
    // Closes the preview. Consent clears itself once it no longer matches; the identity-gated plan is dropped so it does not
    // keep the closed paste alive.
    const reset = useCallback(() => {
        setPendingImport(null);
        setPlanned(null);
        setBlueprintAskOut(false);
        setImportSelections(freshImportSelections());
    }, [setBlueprintAskOut]);
    /** Ticks or unticks a category; a unit plan picked for the old selections no longer applies */
    const toggleSelection = useCallback((key: keyof ImportSelections) => {
        setPlanned(null);
        setImportSelections(prev => ({ ...prev, [key]: !prev[key] }));
    }, []);
    // the panel of a pasted blueprint shows the layout once a question was asked, so the dialog is wider then
    const blueprint_asked = blueprint !== undefined && !pending_import?.reduction
        && (blueprint.pasted.questions.length > 0 || Object.keys(blueprint.answers).length > 0);
    // a pasted blueprint imports nothing while a blocking question is open, after its last ask failed, or while its last ask is out
    const blueprint_state: PasteState['blueprint'] = blueprint
        ? { questions: unresolvedCount(blueprint.pasted.questions), failed: blueprint.failed, asking: blueprint_ask_out,
            missing_circuit_recipes: blueprint.pasted.missing_circuit_recipes,
            requester_blockers: blueprint.pasted.requester_blockers,
            silo_blockers: blueprint.pasted.silo_blockers,
            unsourced_chests: blueprint.pasted.unsourced_chests,
            chestName: number => {
                const entity = blueprint.pasted.entities.find(entry => entry.entity_number === number);
                const id = pictureNumberOf(blueprint.pasted, number);
                return entity?.name === 'infinity-chest' ? `Infinity chest ${id}` : chestLabel({ id, type: entity?.name });
            },
            sourceName: number => {
                const entity = blueprint.pasted.entities.find(entry => entry.entity_number === number);
                if (entity === undefined) return 'its source';
                return entity.row === undefined ? `the ${nameInSentence(itemLabel(entity.name))}` : entityName(entity, itemLabel);
            },
            pictureNumber: number => pictureNumberOf(blueprint.pasted, number),
            choosing_product: product_mode && !current_product ? (section_product_mode ? 'section' : 'blueprint') : undefined } : null;
    // the paste's own causes, with no split: the split's candidate rests on these, so it cannot read its own
    const paste_causes = pending_import && preview ? pasteBlockers({ preview, writes_setpoint: writes_target && pending_import.fill != null,
        blueprint: blueprint_state, itemLabel, acknowledged: acknowledged_current }) : [];

    // Simplification can replace a complete import, never a category the user chose to retain.
    const complete_preview = pending_import && !pending_import.reduction && paste_causes.length === 0
        && preview !== null && replacesWholeBuild(preview);
    const picked_units = pasted?.selection?.units;
    const section_copies = picked_units?.length ? pasted?.parts.find(part => part.copies !== undefined
        && sameUnits(part.units, picked_units))?.copies : undefined;
    const no_suggestion = pasted !== undefined && Option.isNone(pasted.suggested_target);
    let structure_source: RepeatedUnitSource | null = null;
    let simplification_config: Config | null = null;
    if (complete_preview && pending_import) {
        // the whole build after import: the paste's rows alone, with the user's own generator settings
        const rows = {
            ...(current_form.overrides !== undefined && { overrides: current_form.overrides }),
            machines: pending_import.machines,
            inserters: pending_import.inserters,
            belts: pending_import.belts,
            chests: pending_import.chests,
            ...(pending_import.drills.length > 0 && { drills: { configs: pending_import.drills } }),
        };
        if (no_suggestion) {
            if (rows.machines.length > 0) {
                structure_source = { ...rows,
                    ...(pending_import.output_lines != null && { output_lines: pending_import.output_lines }) };
                if (writes_target && pending_import.fill && prospective_target.item !== null) {
                    simplification_config = { ...rows, setpoint: { ...prospective_target, item: prospective_target.item } };
                }
            }
        } else if (pending_import.fill && prospective_target.item !== null) {
            simplification_config = { ...rows, setpoint: { ...prospective_target, item: prospective_target.item } };
        }
        if (simplification_config) {
            // Prove the split with the output lines of these pasted rows and the setpoint it will use.
            const lines = pending_import.output_lines;
            const output_lines = lines == null ? null
                : outputLinesAtSetpoint(lines, pending_import.output_lines_item ?? null, simplification_config.setpoint);
            if (output_lines !== null) simplification_config.output_lines = output_lines;
            if (pending_import.fluid_topology) simplification_config.fluid_topology = withMachineValues(pending_import.fluid_topology, rows.machines);
        }
    }

    const structure = usePlanStructure(structure_source);
    const { answer: plan_as, pending: checking_plan } = usePlanAs(blueprint ? simplification_config : null, no_suggestion ? blueprint : undefined);
    const plan_preview = !simplification_config && structure_source && blueprint
        ? { ...structure_source, setpoint: prospective_target } : simplification_config;
    const setpoint_prompt = !no_suggestion ? undefined : pending_import?.fill == null ? 'Set a setpoint to check these splits.'
        : !writes_target ? 'Select the Setpoint box to check these splits.' : undefined;
    const manual_plan = planned?.source === pending_import ? planned : null;
    const default_copy_plan = section_copies !== undefined && !blueprint?.prefer_whole_section;
    const simplification_key = simplification_config ? configKeyOf(simplification_config) : null;
    const chosen_split = plan_as?.kind === 'available' ? plan_as.splits.find(choice => choice.kind === 'available'
        && choice.plan.sourceConfigKey === simplification_key && (manual_plan ? choice.plan === manual_plan.plan
            : default_copy_plan && choice.split === section_copies)) : undefined;
    const selected_plan = chosen_split?.kind === 'available' ? chosen_split.plan : null;
    // what was typed since the copies of this section are awaited; null where they are refused or not wanted, so a value is its machine's own
    const awaits_copies = default_copy_plan && selected_plan === null && (checking_plan || blueprint_ask_out);
    const typed_since = blueprint?.typed_before_split === undefined ? NOTHING_TYPED : blueprint.typed_before_split;
    const awaited = selected_plan !== null || awaits_copies ? typed_since : null;
    // what was typed for a machine of the chosen split, before the split stood or under it, for that machine and its copies in the paste
    const plan_overrides = useMemo(() => selected_plan && pasted
        ? overridesInEveryCopy(selected_plan, mergedOverrides(typed_since ?? {}, manual_plan?.overrides ?? {}), machineNumbersOf(pasted)) : {},
    [selected_plan, pasted, manual_plan, typed_since]);
    const copy_fallback_reason = simplification_config ? 'The copies split did not pass Check.'
        : pending_import?.fill ? 'Select the Setpoint box to check the copies split.' : 'Set a setpoint to check the copies split.';
    // a unit plan lists its kept machines, numbered as imported: each keeps a pasted machine, whose row in the paste it reads
    const kept_of = selected_plan && pending_import ? new Map(selected_plan.retained.machines.flatMap(it => {
        const source = it.sourceId ?? pending_import.machines[it.sourceIndex]?.id;
        return source === undefined ? [] : [[it.resultId, source] as const];
    })) : null;
    const candidate = selected_plan && pasted ? withUnitOverrides(selected_plan.candidate, kept_of!, machineNumbersOf(pasted), plan_overrides)
        : selected_plan?.candidate;
    // what Import applies: a repeated-unit candidate replaces the original rows, with its own output lines, never the original paste's
    const selected_incoming = selected_plan && candidate && pending_import ? { ...withCandidateBuild(pending_import, candidate),
        ground_inserters: remapGroundInserters(pending_import.ground_inserters, (list, id) =>
            selected_plan.retained[list].find(row => (row.sourceId ?? row.sourceIndex + 1) === id)?.resultId),
        output_lines: candidate.output_lines ?? null, output_lines_item: candidate.output_lines === undefined ? null : candidate.setpoint.item } : pending_import;
    const selected_selections = candidate || current_product ? { ...import_selections, target: true } : import_selections;
    const selected_preview = selected_incoming ? pastePreview(current_form, selected_incoming, selected_selections) : null;
    const selected_blueprint_state = blueprint_state && pasted && pending_import && selected_incoming
        ? { ...blueprint_state, paste_causes: selectedPasteCauses(pasted,
            selected_plan === null ? null : { plan: selected_plan, source: pending_import, result: selected_incoming }) }
        : blueprint_state;
    // the setpoint Import writes: the chosen split's, the fallback's or the whole build's, as Import would apply it. Its rate
    // is checked for the exact precision at its own Copies, never at those of a plan Import will not use; while a copy
    // section's split is being checked, which plan Import uses is not known yet
    const written_setpoint = selected_selections.target ? selected_incoming?.fill?.values ?? blueprint?.setpoint : undefined;
    const setpoint_precision = written_setpoint && !(default_copy_plan && checking_plan)
        ? ratePrecisionProblem(written_setpoint.items_per_second, written_setpoint.copies) : null;
    // why Import is off: the causes of what Import would apply, the candidate's where a split is picked
    const import_causes = selected_incoming && selected_preview ? pasteBlockers({ preview: selected_preview,
        writes_setpoint: selected_selections.target && selected_incoming.fill != null, blueprint: selected_blueprint_state, itemLabel, acknowledged: acknowledged_current,
        setpoint_draft, setpoint_precision, lane_rate_drafts }) : [];
    if (default_copy_plan && checking_plan) import_causes.push({ code: 'asking', text: 'Checking this section for import as copies…', progress: true });
    const can_import = pending_import !== null && import_causes.length === 0;
    // the build after import, as Import makes it: the paste's rows where they replace, the current build's where they do not
    const importedForm = (): ConfigFormData | null => {
        if (!pending_import || !selected_incoming) return null;
        return applyPaste(current_form, selected_incoming, selected_selections, written_setpoint,
            blueprint ? { research: selected_plan ? researchForPlan(blueprint.pasted.research, selected_plan) : blueprint.pasted.research,
                copy_offset: candidate ? candidate.setpoint.copy_offset ?? null : blueprint.pasted.copy_offset } : undefined);
    };
    // the paste that the build after import keeps as a blueprint: only where every row of that build comes from it
    const pasteToStore = () => {
        if (!pending_import || !blueprint || !selected_incoming || !selected_preview || !replacesWholeBuild(selected_preview)) return null;
        // values typed on the whole paste are in its own rows, those typed under a split in the split's rows only
        const changed = [pending_import, selected_incoming].some(({ machines }) => hasTypedValues(blueprint.pasted, machines));
        return { text: blueprint.text, removed_entities: blueprint.pasted.removed_entities, changed };
    };
    // the Layout view edits a whole blueprint: null where the dialog shows none
    const layout_paste = blueprint === undefined || pending_import?.reduction ? null
        : blueprint.selection.length === 0 && blueprint.product === undefined && !selected_plan && import_selections.target
            && selected_preview !== null && replacesWholeBuild(selected_preview);
    // what keeps a blueprint that has been read out of the Layout view
    const layout_hint = layout_paste !== false || selected_preview === null ? null
        : blueprint?.selection.length === 0 && (pasted?.products?.length ?? 0) > 1 ? PASTE_INTO_LAYOUT.products : PASTE_INTO_LAYOUT.whole;
    // the clock generator's refusals of the inserters of the build after import, asked again whenever that build changes
    const refusal_config = (() => {
        if (!pending_import || import_causes.some(cause => cause.code === 'nothing' || cause.code === 'product')) return null;
        const form = importedForm();
        return form === null ? null : formDataToConfig(form);
    })();
    const refusal_snapshot = useConfigSnapshot(refusal_config);
    // an inserter or drill that loads a blocked silo is refused by the paste's own cause, so the clock generator says nothing more of it
    const pastes = (list: ImportList) => selected_preview?.counts.find(row => row.category === list)?.replacing === true;
    const blockedRows = (list: 'inserters' | 'drills') => pastes(list) ? (pasted?.silo_blockers ?? []).flatMap(blocker => blocker[list]) : [];
    const refused_rows = JSON.stringify({ inserters: blockedRows('inserters'), drills: blockedRows('drills') } satisfies RefusedRows);
    const refusal_key = refusal_snapshot === null ? null : `${refusal_snapshot.key}\n${refused_rows}`;
    const [clock_refusals, setClockRefusals] = useState<{ key: string; refusals: readonly PasteRefusal[] } | null>(null);
    useEffect(() => {
        if (refusal_snapshot === null) return;
        const { key, config } = refusal_snapshot;
        const asked_key = `${key}\n${refused_rows}`;
        let live = true;
        // an answer that is no list (none, or a failed ask) shows no refusal: Check still refuses the build after import
        askEngine({ kind: 'paste-refusals', config, already_refused: JSON.parse(refused_rows) as RefusedRows }).then(
            refusals => { if (live) setClockRefusals({ key: asked_key, refusals: Array.isArray(refusals) ? refusals : [] }); },
            () => { if (live) setClockRefusals({ key: asked_key, refusals: [] }); });
        return () => { live = false; };
    }, [refusal_snapshot, refused_rows]);
    const refusals = clock_refusals !== null && clock_refusals.key === refusal_key ? clock_refusals.refusals : [];
    /** The pasted entity of a row that Import would write: a unit plan's row goes back to the pasted row it keeps */
    const pastedEntity = (list: ImportList, id: number): MessageEntity | null => {
        const kept = selected_plan?.retained[list].find(row => row.resultId === id);
        const source = selected_plan ? kept && (kept.sourceId ?? pending_import?.[list][kept.sourceIndex]?.id) : id;
        const entity_number = pasted === undefined || source === undefined ? null : toEntityNumber(pasted, { list, id: source });
        return entity_number === null ? null : { entity_number };
    };
    /** As `pastedEntity`, for a row of the build after import: null where that list keeps the current build's rows */
    const importedEntity = (list: ImportList, id: number) =>
        selected_preview?.counts.find(row => row.category === list)?.replacing ? pastedEntity(list, id) : null;
    /** What a ground inserter's other hand reaches; a belt row can hold several lines, so a belt is found under the hand */
    const connectedEntity = ({ connected, end, pickup, drop }: GroundInserterNote): MessageEntity | null => {
        if (connected === undefined || pasted === undefined) return null;
        const hand = end === 'drop' ? pickup : drop;
        const piece = connected.list !== 'belts' || hand === undefined ? undefined : pictureOf(pasted).layout.route_pieces?.find(it =>
            Math.abs(it.x - hand.x) <= it.width / 2 && Math.abs(it.y - hand.y) <= it.height / 2);
        return piece === undefined ? pastedEntity(connected.list, connected.id) : { line: piece.line };
    };
    // a refused capture of an inserter imported with its pasted id is said in its note's words, and that note leaves Notes
    const pasted_inserters = pasted && !candidate && selected_preview?.counts.find(row => row.category === 'inserters')?.replacing === true
        ? pasted : null;
    const notes_shown_as_causes = new Set<ImportNote>();
    const ground_inserters = selected_incoming?.ground_inserters ?? [];
    if (ground_inserters.length > 0) {
        for (const note of pasted?.notes ?? []) {
            if (note.code.startsWith('inserter-left-out:ground-')) notes_shown_as_causes.add(note);
        }
    }
    const requester_notes = pasted?.notes.filter(note => note.code === 'chest:requester-stock') ?? [];
    for (const note of requester_notes) notes_shown_as_causes.add(note);
    /** What an inserter of the build after import takes from and drops to, of the paste */
    const endsOf = (id: number): NamedEntity[] => {
        const inserter = refusal_snapshot?.config.inserters.find((row, index) => (row.id ?? index + 1) === id);
        const owner = importedEntity('inserters', id);
        return inserter === undefined ? [] : namesOfEnds(inserter, refusal_snapshot!.config.chests, (slot, row) => {
            const entity = importedEntity(row.list, row.id);
            const line = entity !== null && pasted !== undefined && owner !== null && 'entity_number' in owner ? lineUnderHand(pictureOf(pasted), owner.entity_number, slot) : null;
            return line ?? entity;
        });
    };
    /** The imported entity of a reference between the two builds; the other one has no place in the picture */
    const crossingNames = ({ direction, owner_type, owner_id, endpoint_type, endpoint_id }: PasteReferenceWarning): NamedEntity[] => {
        const [type, id] = direction === 'incoming-to-retained' ? [owner_type, owner_id] as const : [endpoint_type, endpoint_id] as const;
        const entity = importedEntity(`${type}s`, id);
        return entity === null ? [] : [{ name: entityLabel(type, id), entity }];
    };
    const clock_causes = refusals.map((refusal): { text: string; names: NamedEntity[] } => {
        const names = [...namesOfRefusal(refusal, importedEntity), ...refusal.inserter_ids.flatMap(endsOf)];
        if (refusal.kind !== 'capture') return { text: refusal.text, names };
        const id = refusal.inserter_ids[0];
        const entity = pasted_inserters?.entities.find(it => it.row?.list === 'inserters' && it.row.id === id);
        const note = entity && pasted_inserters!.notes.find(it => it.entity_number === entity.entity_number && it.code.startsWith('pickup:'));
        if (note) notes_shown_as_causes.add(note);
        return { text: `${entityLabel('inserter', id)}: ${note ? noteText(note) : refusal.text}`, names };
    });
    const import_errors = import_causes.filter(cause => !cause.progress).map(cause => {
        const id = cause.code === 'geometry' ? selected_preview?.geometry_inserter : undefined;
        const entity = id === undefined ? null : importedEntity('inserters', id);
        return entity === null ? cause : { ...cause, names: [{ name: entityLabel('inserter', id!), entity }] };
    });
    // a wait that is not the first cause stands in a line of its own, so the line of the first cause does not hide it
    const later_progress = import_causes.slice(1).find(cause => cause.progress);
    // what each category row does not import of what the paste read, by reason: of the import's own answer, never of a split or a selection
    const left_out: Partial<Record<ImportList, string | null>> = pasted && !pending_import?.reduction
        ? Object.fromEntries(IMPORT_LISTS.map(category => [category, leftOutLine(category, pasted)])) : {};
    const displayed_setpoint = candidate?.setpoint ?? blueprint?.setpoint;
    const imported_copies = (written_setpoint ?? current_target).copies;
    const asked_copies = blueprint && heldSetpoint(blueprint, import_selections.target, current_target).copies;
    const fluid_products = pasted?.fluid_products ?? [];
    const paste_setpoint_refusal = pasted?.setpoint_refusal;
    const show_paste_setpoint_refusal = paste_setpoint_refusal !== undefined && (
        !pending_import?.fill || paste_setpoint_refusal.code !== 'unsupported-fluid-recipe'
        || pasted?.machines.some(machine => machine.recipe.name !== paste_setpoint_refusal.recipe)
    );
    // the items the paste names, each once: their qualities are picked in the item picker's quality row
    const file_items = [
        ...(pasted?.questions.flatMap(question => question.candidates) ?? []),
        ...(pasted?.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient)) ?? []),
        ...(pasted?.inserters.flatMap(inserter => inserter.filters ?? []) ?? []),
        ...(pasted?.products?.map(product => product.item) ?? []),
        ...(pasted?.suggested_target._tag === 'Some' ? [pasted.suggested_target.value.target.item] : []),
    ].filter(isItemRef);
    const paste_item_names = [...new Set([...item_names, ...file_items.map(item => item.name)])];
    const paste_setpoint_items = [...new Set([...paste_item_names, ...fluid_products.map(item => item.name)])];
    // the unit is the product's own: a fluid's, whether or not a pasted machine makes it
    const fluid_selected = displayed_setpoint !== undefined && displayed_setpoint.item !== null && FLUIDS.has(displayed_setpoint.item.name);
    // a chosen split without connections has none: the paste's do not stand in for them
    const modeled_fluid = displayed_setpoint !== undefined && modeledFluidProducts((candidate ?? pasted)?.fluid_topology)
        .some(entry => sameItem(entry, displayed_setpoint.item));
    const selected_inserters = candidate?.inserters ?? prospective_inserters;
    const selected_machines = candidate?.machines ?? prospective_machines;
    const unit_outline = planUnitOutline(plan_as, selected_plan, structure);
    const force_full_import = !blueprint && simplification_key !== null && pending_import?.repeated_source_key === simplification_key;
    return {
        pending_import, setPendingImport,
        import_selections, setImportSelections,
        setSetpointDraft, setLaneRateDrafts,
        setPlanned, plan_overrides,
        setAcknowledged, reset, toggleSelection,
        acknowledged_current,
        blueprint, product_mode, section_product_mode, current_product,
        blueprint_ask_out, setBlueprintAskOut,
        live_blueprint_ref,
        blueprint_asked,
        complete_preview, section_copies,
        simplification_config, simplification_key, structure, plan_as, checking_plan, plan_preview, setpoint_prompt,
        default_copy_plan, selected_plan, awaited, copy_fallback_reason, kept_of, candidate,
        selected_incoming, selected_selections, selected_preview,
        import_causes, can_import, importedForm, pasteToStore, layout_paste, layout_hint,
        notes_shown_as_causes, ground_inserters, connectedEntity, crossingNames, requester_notes, clock_causes,
        import_errors, later_progress, left_out, displayed_setpoint, imported_copies, asked_copies,
        pasted, paste_setpoint_refusal, show_paste_setpoint_refusal,
        paste_item_names, paste_setpoint_items, fluid_selected, modeled_fluid,
        selected_inserters, selected_machines, unit_outline, force_full_import,
    };
}

export type ImportPreviewState = ReturnType<typeof useImportPreviewState>;
