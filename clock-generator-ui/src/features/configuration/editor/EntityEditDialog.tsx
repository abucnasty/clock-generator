import type { SelectorEntityType } from '../../../utils/entitySelector';
import { ItemIcon } from '../../../components/ItemIcon';
import { sameItem, sameRecipe, type ItemRef } from "clock-generator/light";
import { Close, DeleteOutline } from '@mui/icons-material';
import {
    Alert,
    Box,
    Dialog,
    DialogContent,
    DialogTitle,
    IconButton,
    Typography,
} from '@mui/material';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useGameNames } from '../../../hooks/useGameNames';
import { useMachineFacts } from '../../../hooks/useMachineFacts';
import type { ChestType } from 'clock-generator/light';
import type {
    BeltFormData,
    ChestFormData,
    DrillFormData,
    InserterFormData,
    MachineFormData,
} from '../../../hooks/useConfigForm';
import { isContainerChest } from '../../../hooks/useConfigForm';
import { beltStrategyUpdate, chestTypeIcon } from '../../../utils/configForm/formData';
import type { FormLaneFacts } from '../../../utils/laneFacts';
import { chestLabel, entityLabel } from '../../../utils/entityLabel';
import { SELECT_NAMES } from '../../../utils/a11yLabels';
import { RecipeNotMadeNote } from '../../../components/MachineFields';
import { BeltLaneFields, BeltStrategyField, ChestFields, EntityTypeField, MachineSettingsFields } from '../../../components/EntityFields';
import { DiscardChangesDialog } from '../../../components/DiscardChangesDialog';
import { DraftFooter } from './DraftFooter';
import { switchedChest } from '../../../utils/configForm/edits';
import { changedFields, useDraftFields } from './useDraftFields';
import { FactorioIcon } from '../../../components/FactorioIcon';
import { DrillTargetField } from '../../../components/DrillTargetField';
import type { DrillTargetBuild } from '../../../utils/drillTarget';
import { OutputChestAlert } from '../../../components/OutputChestAlert';
import { ItemPickerField } from '../../../components/ItemPickerField';
import { MINED_NO_QUALITY } from '../../../utils/minedItems';
import { useCraftingMachines, useMachineRecipeOptions } from '../../../hooks/useCraftingMachines';
import { placesResults, recipePatch } from '../../../utils/machinePrototype';
import { ResultTargetField } from '../../../components/ResultTargetField';
import { DrillSpeedField } from '../../../components/DrillSpeedField';
import { InserterConfigPanel } from './InserterConfigPanel';
import { InserterIcon } from '../../../components/InserterIcon';
import { MachineFactsAccordion } from '../../../components/MachineFactsAccordion';
import { BELT_TYPES, DRILL_TYPES, entityTypeLabel } from '../../../components/entityTypes';
import { DROP_BELT_READ_ONLY, beltGeometryEditProblem, hasImportedBeltDrops } from '../../../utils/inserterMetadata';
import type { OutputTransferGenerationIssue, OutputTransferSummary } from 'clock-generator/browser';
import type { RecipeLookup } from '../../../worker/types';
import { OutputTransferPanel } from '../../../components/OutputTransferPanel';

// ---- Props ----

export interface EntityEditDialogProps {
    open: boolean;
    onClose: () => void;
    entity_type: SelectorEntityType | null;
    entity_id: number | null;
    machines: MachineFormData[];
    inserters: InserterFormData[];
    belts: BeltFormData[];
    chests: ChestFormData[];
    drills?: DrillFormData[];
    output_transfers?: readonly OutputTransferSummary[] | null;
    output_generation_issues?: OutputTransferGenerationIssue[];
    output_transfers_loading?: boolean;
    onFixOutput?: (machineId: number, item: ItemRef) => void;
    onEditInserter?: (id: number) => void;
    recipe_names: string[];
    item_names: string[];
    /** The resources a drill can mine: those that are items */
    mined_item_names: string[];
    getRecipeInfo: RecipeLookup;
    /** Saves a machine's edited fields as one edit; a field set to undefined is removed */
    onPatchMachine: (index: number, patch: Partial<MachineFormData>) => void;
    onUpdateInserter: (index: number, updates: Partial<InserterFormData>) => void;
    onUpdateBelt: (index: number, updates: Partial<BeltFormData>) => void;
    onUpdateChest: (index: number, updates: Partial<ChestFormData>) => void;
    onSwitchChestType: (index: number, newType: typeof ChestType[keyof typeof ChestType]) => void;
    onUpdateDrill?: (index: number, updates: Partial<DrillFormData>) => void;
    onDeleteMachine?: (index: number) => void;
    onDeleteInserter?: (index: number) => void;
    onDeleteBelt?: (index: number) => void;
    onDeleteChest?: (index: number) => void;
    onDeleteDrill?: (index: number) => void;
    /** The lanes of a belt being edited as the engine reads them; none, only what the belt states shows */
    laneFactsOf?: (belt: BeltFormData) => FormLaneFacts | null;
    /** The copies of the build: a lane's sharing is asked where there is more than one */
    copies?: number;
}

// ---- Drill section ----

function DrillEditSection({
    drill,
    entity_index,
    build,
    getRecipeInfo,
    mined_item_names,
    output_transfer,
    output_transfer_loading,
    onEditInserter,
    onUpdate,
}: {
    drill: DrillFormData;
    entity_index: number;
    build: DrillTargetBuild;
    getRecipeInfo: RecipeLookup;
    mined_item_names: string[];
    output_transfer: OutputTransferSummary | null;
    output_transfer_loading: boolean;
    onEditInserter?: (id: number) => void;
    onUpdate: (index: number, updates: Partial<DrillFormData>) => void;
}) {
    const { itemLabel } = useGameNames();
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <EntityTypeField label="Drill Type" value={drill.type} options={DRILL_TYPES}
                input_aria_label={SELECT_NAMES.drillType} nameOf={value => entityTypeLabel(value, itemLabel)}
                onChange={type => onUpdate(entity_index, { type: type as DrillFormData['type'] })} sx={{ width: '100%' }} />

            <ItemPickerField value={drill.mined_item_name} options={mined_item_names} label="Mined Resource"
                input_aria_label={`Mined Resource, ${entityLabel('drill', drill.id)}`} clearable={false} no_quality={MINED_NO_QUALITY}
                onChange={value => { if (value) onUpdate(entity_index, { mined_item_name: value }); }} />

            <DrillSpeedField value={drill.speed_bonus} onChange={speed_bonus => onUpdate(entity_index, { speed_bonus })} />

            <OutputTransferPanel summary={output_transfer} chests={build.chests} inserters={build.inserters} belts={build.belts} fallback_items={drill.mined_item_name ? [drill.mined_item_name] : []} loading={output_transfer_loading} onEditInserter={onEditInserter}
                control={<DrillTargetField drill={drill} build={build} getRecipeInfo={getRecipeInfo} sx={{ width: '100%', mb: 1 }}
                    onChange={target => onUpdate(entity_index, { target })} />} />
        </Box>
    );
}

// ---- Main dialog ----

export function EntityEditDialog({
    open,
    onClose,
    entity_type,
    entity_id,
    machines,
    inserters,
    belts,
    chests,
    drills,
    recipe_names,
    item_names,
    mined_item_names,
    getRecipeInfo,
    onPatchMachine,
    onUpdateInserter,
    onUpdateBelt,
    onUpdateChest,
    onSwitchChestType,
    onUpdateDrill,
    onDeleteMachine,
    onDeleteInserter,
    onDeleteBelt,
    onDeleteChest,
    onDeleteDrill,
    output_transfers,
    output_generation_issues = [],
    output_transfers_loading = false,
    onFixOutput,
    onEditInserter,
    laneFactsOf,
    copies = 1,
}: EntityEditDialogProps) {
    const { itemLabel } = useGameNames();
    const geometry_help_id = useId();
    const { entity, entityIndex, title, iconName } = useMemo(() => {
        if (!entity_type || entity_id === null) {
            return { entity: null, entityIndex: -1, title: '', iconName: '' };
        }
        switch (entity_type) {
            case 'machine': {
                const idx = machines.findIndex(m => m.id === entity_id);
                if (idx === -1) return { entity: null, entityIndex: -1, title: '', iconName: '' };
                const m = machines[idx];
                return { entity: m, entityIndex: idx, title: entityLabel('machine', m.id), iconName: m.recipe?.name ?? 'assembling-machine-3' };
            }
            case 'belt': {
                const idx = belts.findIndex(b => b.id === entity_id);
                if (idx === -1) return { entity: null, entityIndex: -1, title: '', iconName: '' };
                const b = belts[idx];
                return { entity: b, entityIndex: idx, title: entityLabel('belt', b.id), iconName: b.type };
            }
            case 'chest': {
                const idx = chests.findIndex(c => c.id === entity_id);
                if (idx === -1) return { entity: null, entityIndex: -1, title: '', iconName: '' };
                const c = chests[idx];
                return { entity: c, entityIndex: idx, title: chestLabel(c), iconName: chestTypeIcon(c.type) };
            }
            case 'inserter': {
                const idx = inserters.findIndex(i => i.id === entity_id);
                if (idx === -1) return { entity: null, entityIndex: -1, title: '', iconName: '' };
                const ins = inserters[idx];
                return { entity: ins, entityIndex: idx, title: entityLabel('inserter', ins.id), iconName: 'stack-inserter' };
            }
            case 'drill': {
                const idx = (drills ?? []).findIndex(d => d.id === entity_id);
                if (idx === -1) return { entity: null, entityIndex: -1, title: '', iconName: '' };
                const d = (drills ?? [])[idx];
                return { entity: d, entityIndex: idx, title: entityLabel('drill', d.id), iconName: d.type };
            }
        }
    }, [entity_type, entity_id, machines, inserters, belts, chests, drills]);
    const drill_target_build = useMemo(() => ({ machines, belts, chests, inserters, drills: drills ?? [] }), [machines, belts, chests, inserters, drills]);

    const handleDelete = () => {
        if (entityIndex === -1) return;
        switch (entity_type) {
            case 'machine': onDeleteMachine?.(entityIndex); break;
            case 'inserter': onDeleteInserter?.(entityIndex); break;
            case 'belt': onDeleteBelt?.(entityIndex); break;
            case 'chest': onDeleteChest?.(entityIndex); break;
            case 'drill': onDeleteDrill?.(entityIndex); break;
        }
        onClose();
    };

    const can_delete = entity_type && entityIndex !== -1 && (
        (entity_type === 'machine' && !!onDeleteMachine) ||
        (entity_type === 'inserter' && !!onDeleteInserter) ||
        (entity_type === 'belt' && !!onDeleteBelt) ||
        (entity_type === 'chest' && !!onDeleteChest) ||
        (entity_type === 'drill' && !!onDeleteDrill)
    );

    // Each opening starts from the current saved entity.
    const [inserter_dirty, setInserterDirty] = useState(false);
    // the inserter as its draft stands: the title icon shows a picked kind and quality before Save
    const [inserter_draft, setInserterDraft] = useState<InserterFormData | null>(null);
    const saved_chest = entity_type === 'chest' ? entity as ChestFormData | null : null;
    const opening = open && entity ? `${saved_chest?.type ?? entity_type}:${entity._uuid}` : null;
    // A switch changes the shape of the row. Compare against the same conversion Save will apply.
    const [switched, setSwitched] = useState<ChestType | null>(null);
    const chest_base = useMemo(() => saved_chest && switched ? switchedChest(saved_chest, switched) : saved_chest, [saved_chest, switched]);
    const base = chest_base ?? entity;
    const { fields, update, replace } = useDraftFields(base, opening);
    const edits = useMemo(() => {
        // Normal still clears export rates that arrive after the choice, before Save.
        if (entity_type !== 'belt' || !base || !('strategy' in fields) || fields.strategy !== undefined || 'lanes' in fields) return fields;
        const belt = base as BeltFormData;
        return belt.lanes.some(lane => lane.consumption_per_second !== undefined) ? { ...fields, ...beltStrategyUpdate(belt, 'normal') } : fields;
    }, [entity_type, base, fields]);
    // An inactive chest setting follows the latest row unless it too was edited before switching.
    const memory = useDraftFields<NonNullable<ChestFormData['_chest_settings']>>(chest_base?._chest_settings ?? {}, opening);
    const draft = useMemo(() => base && {
        ...base, ...edits, ...(chest_base && switched && { _chest_settings: { ...chest_base._chest_settings, ...memory.fields } }),
    } as typeof entity, [base, edits, chest_base, switched, memory.fields]);
    const switchDraft = (type: ChestType, disposal = false) => {
        if (!saved_chest) return;
        const next = switchedChest(draft as ChestFormData, type, disposal);
        const converted = switchedChest(saved_chest, type);
        const keys = [...new Set([...Object.keys(next), ...Object.keys(converted)])]
            .filter(key => key !== '_chest_settings' && key !== '_uuid' && key !== 'id') as (keyof ChestFormData)[];
        setSwitched(type);
        memory.replace(next._chest_settings ?? {});
        replace(changedFields(next, converted, keys));
    };
    const crafting_machines = useCraftingMachines();
    const machine_recipes = useMachineRecipeOptions(entity_type === 'machine' ? (draft as MachineFormData | null)?.prototype : undefined, recipe_names);
    const [confirm_open, setConfirmOpen] = useState(false);
    const [save_problem, setSaveProblem] = useState<string | null>(null);
    const pending_route_action = useRef<(() => void) | null>(null);
    const route_action_frame = useRef<number | null>(null);
    useEffect(() => () => {
        if (route_action_frame.current !== null) cancelAnimationFrame(route_action_frame.current);
    }, []);
    // each opening gets a fresh panel: one reopened while the last closing fades out must not keep that draft
    const [open_count, setOpenCount] = useState(0);
    const [previous_opening, setPreviousOpening] = useState(opening);
    if (opening !== previous_opening) {
        setPreviousOpening(opening);
        if (open) {
            setOpenCount((count) => count + 1);
            setSwitched(null);
            setInserterDirty(false);
            setConfirmOpen(false);
            setSaveProblem(null);
        }
    }
    const requestClose = () => {
        // a closing dialog (its fade-out) has nothing left to ask about
        if (!open) return;
        pending_route_action.current = null;
        if (dirty) {
            setConfirmOpen(true);
        } else {
            onClose();
        }
    };

    const type_changed = switched && saved_chest && switched !== saved_chest.type;
    const dirty = entity_type === 'inserter' ? inserter_dirty : !!type_changed || Object.keys(edits).length > 0;
    const requestRouteAction = (action: () => void) => {
        if (!open) return;
        pending_route_action.current = action;
        if (dirty) setConfirmOpen(true);
        else onClose();
    };
    const updateDraft = (_index: number, updates: object) => {
        setSaveProblem(null);
        update(updates);
    };
    const updateDrillDraft = (index: number, updates: Partial<DrillFormData>) => {
        const saved_target = (entity as DrillFormData | null)?.target;
        const target = updates.target;
        if (target && saved_target?.type === target.type && saved_target.id === target.id) {
            updateDraft(index, { ...updates, target: saved_target });
        } else {
            updateDraft(index, updates);
        }
    };
    const saveDraft = () => {
        if (!draft || !entity) return;
        if (entity_type === 'belt') {
            const problem = beltGeometryEditProblem(inserters, entity as BeltFormData, edits as Partial<BeltFormData>);
            if (problem) {
                setSaveProblem(`${title}: ${problem}`);
                return;
            }
        }
        switch (entity_type) {
            case 'machine': onPatchMachine(entityIndex, edits as Partial<MachineFormData>); break;
            case 'belt': onUpdateBelt(entityIndex, edits as Partial<BeltFormData>); break;
            case 'drill': onUpdateDrill?.(entityIndex, edits as Partial<DrillFormData>); break;
            case 'chest': {
                const chest = draft as ChestFormData;
                if (type_changed) onSwitchChestType(entityIndex, chest.type);
                // Container settings live across type switches but never dirty the visible fields on their own.
                const remember = (type_changed || isContainerChest(chest)) && Object.keys(memory.fields).length > 0;
                if (remember || Object.keys(edits).length) onUpdateChest(entityIndex, {
                    ...edits as Partial<ChestFormData>, ...(remember && { _chest_settings: chest._chest_settings }),
                });
                break;
            }
        }
        onClose();
    };

    const machine_entity = draft && entity_type === 'machine' ? draft as MachineFormData : null;
    const { facts: machine_facts, error: machine_facts_error, updating: machine_facts_updating } = useMachineFacts(
        machine_entity ?? { recipe: null, productivity: 0, crafting_speed: 1 }, open);
    const saved_machine = entity_type === 'machine' ? entity as MachineFormData | null : null;
    const routes_match_draft = machine_entity && saved_machine && sameRecipe(machine_entity.recipe, saved_machine.recipe)
        && Object.keys(changedFields(machine_entity, saved_machine, ['prototype', 'result_target'])).length === 0;

    return (
        <>
            <Dialog
                open={open}
                onClose={requestClose}
                // Let the modal release focus and finish its React commit before
                // navigating to another editor or an item repair.
                slotProps={{ transition: { onEnter: () => {
                    pending_route_action.current = null;
                    if (route_action_frame.current !== null) cancelAnimationFrame(route_action_frame.current);
                    route_action_frame.current = null;
                }, onExited: () => {
                    const action = pending_route_action.current;
                    pending_route_action.current = null;
                    if (action) route_action_frame.current = requestAnimationFrame(() => {
                        route_action_frame.current = null;
                        action();
                    });
                } } }}
                // it edits an entity by its place in the list, which an Undo could move: it withdraws the offer
                data-edits-build=""
                maxWidth={entity_type === 'inserter' ? 'md' : 'sm'}
                fullWidth
                PaperProps={{ sx: { bgcolor: 'background.paper' } }}
                // named by the title text, not by the title bar with its buttons
                aria-labelledby="entity-edit-title"
            >            <DialogTitle id="entity-edit-bar" sx={{ display: 'flex', alignItems: 'center', gap: 1.5, pr: 1, pb: 1 }}>
                    {entity_type === 'inserter' && entity
                        ? <InserterIcon value={inserter_draft?._uuid === (entity as InserterFormData)._uuid ? inserter_draft : entity as InserterFormData} size={28} />
                        : machine_entity?.recipe ? <ItemIcon item={machine_entity.recipe} recipe size={28} alt="" />
                            : iconName && <FactorioIcon name={iconName} size={28} alt="" />}
                    <Typography id="entity-edit-title" variant="h6" component="span" sx={{ flex: 1 }}>
                        {title}
                    </Typography>
                    {can_delete && (
                        <IconButton onClick={handleDelete} size="small" aria-label="Delete entity" color="error">
                            <DeleteOutline />
                        </IconButton>
                    )}
                    <IconButton onClick={requestClose} size="small" aria-label="Close dialog">
                        <Close />
                    </IconButton>
                </DialogTitle>

                {/* the inserter editor keeps Cancel and Save in a bar stuck to the bottom: a field reached with Tab stops
                    above it instead of under it (WCAG 2.4.11) */}
                <DialogContent key={open_count} sx={{ p: 0, scrollPaddingBottom: 72 }}>
                    {machine_entity && (
                        <Box sx={{ p: 2 }}>
                            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                <ItemPickerField kind="recipe" options={machine_recipes.options} search_only_ids={machine_recipes.search_only} value={machine_entity.recipe}
                                    onChange={value => updateDraft(entityIndex, recipePatch(machine_entity, value, crafting_machines))}
                                    label="Recipe" input_aria_label="Recipe" allow_custom />
                                <RecipeNotMadeNote machine={machine_entity} sx={{ mt: -1 }} />
                                <OutputTransferPanel
                                    summary={routes_match_draft
                                        ? output_transfers?.find(transfer => transfer.source.type === 'machine' && transfer.source.id === entity_id) ?? null : null}
                                    chests={chests} inserters={inserters} belts={belts} facts={machine_facts_updating ? null : machine_facts}
                                    fallback_items={machine_entity.recipe ? getRecipeInfo(machine_entity.recipe)?.results ?? [] : []} loading={Boolean(routes_match_draft && output_transfers_loading)}
                                    generation_issues={routes_match_draft ? output_generation_issues.filter(issue => issue.machine_id === entity_id) : []}
                                    onFix={onFixOutput ? item => requestRouteAction(() => onFixOutput(entity_id ?? 0, item)) : undefined}
                                    onEditInserter={onEditInserter ? id => requestRouteAction(() => onEditInserter(id)) : undefined}
                                    control={placesResults(machine_entity, crafting_machines) ? <ResultTargetField machine={machine_entity} machine_label={title}
                                        build={drill_target_build} getRecipeInfo={getRecipeInfo} sx={{ width: '100%', mb: 1 }}
                                        onChange={result_target => updateDraft(entityIndex, { result_target })} /> : undefined} />
                                <MachineSettingsFields machine={machine_entity} dialog
                                    onChange={(field, value) => updateDraft(entityIndex, { [field]: value })}
                                    onPatch={patch => updateDraft(entityIndex, patch)} />
                            </Box>
                            {machine_entity.recipe && (
                                <MachineFactsAccordion machine_id={entity_id ?? 0} facts={machine_facts_updating ? null : machine_facts} error={machine_facts_error} heading_level={3} />
                            )}
                        </Box>
                    )}
                    {draft && entity_type === 'belt' && (
                        <Box sx={{ p: 2, display: 'flex', flexDirection: 'column', gap: 2 }}>
                            {hasImportedBeltDrops(inserters, draft.id) && <Typography id={geometry_help_id} variant="body2">{DROP_BELT_READ_ONLY}</Typography>}
                            <EntityTypeField label="Belt Type" value={(draft as BeltFormData).type} options={BELT_TYPES}
                                read_only={hasImportedBeltDrops(inserters, draft.id)}
                                described_by={hasImportedBeltDrops(inserters, draft.id) ? geometry_help_id : undefined}
                                input_aria_label={SELECT_NAMES.beltType} nameOf={value => entityTypeLabel(value, itemLabel)}
                                onChange={type => updateDraft(entityIndex, { type })} sx={{ width: '100%' }} />
                            <BeltStrategyField belt={draft as BeltFormData} dialog onChange={update => updateDraft(entityIndex, update)} />
                            <BeltLaneFields belt={draft as BeltFormData} item_names={item_names} read_only={hasImportedBeltDrops(inserters, draft.id)} dialog
                                facts={laneFactsOf?.(draft as BeltFormData) ?? null} copies={copies}
                                onChange={update => updateDraft(entityIndex, update)} />
                        </Box>
                    )}
                    {draft && entity_type === 'chest' && (
                        <Box sx={{ p: 2 }}>
                            <OutputChestAlert chests={[draft as ChestFormData]} inserters={inserters} belts={belts} focus_targets={false}
                                onEnableRemoval={() => updateDraft(entityIndex, { remove_unfiltered_items: true })}
                                onSwitchType={(_index, type) => switchDraft(type, true)} />
                            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                <ChestFields chest={draft as ChestFormData} item_names={item_names} dialog
                                    onChange={update => updateDraft(entityIndex, update)}
                                    onSwitchType={type => switchDraft(type)} />
                            </Box></Box>
                    )}
                    {entity && entity_type === 'inserter' && (
                        <InserterConfigPanel
                            inserter={entity as InserterFormData}
                            entity_index={entityIndex}
                            machines={machines}
                            inserters={inserters}
                            belts={belts}
                            chests={chests}
                            drills={drills}
                            item_names={item_names}
                            getRecipeInfo={getRecipeInfo}
                            onUpdate={onUpdateInserter}
                            onClose={onClose}
                            onDirtyChange={setInserterDirty}
                            onDraftChange={setInserterDraft}
                            onCancel={requestClose}
                        />
                    )}
                    {draft && entity_type === 'drill' && onUpdateDrill && (
                        <Box sx={{ p: 2 }}><DrillEditSection
                            drill={draft as DrillFormData}
                            entity_index={entityIndex}
                            build={drill_target_build}
                            getRecipeInfo={getRecipeInfo}
                            mined_item_names={mined_item_names}
                            output_transfer={entity && JSON.stringify((draft as DrillFormData).target) === JSON.stringify((entity as DrillFormData).target)
                                && sameItem((draft as DrillFormData).mined_item_name, (entity as DrillFormData).mined_item_name)
                                ? output_transfers?.find(transfer => transfer.source.type === 'drill' && transfer.source.id === entity_id) ?? null : null}
                            output_transfer_loading={output_transfers_loading}
                            onEditInserter={onEditInserter ? id => requestRouteAction(() => onEditInserter(id)) : undefined}
                            onUpdate={updateDrillDraft}
                        /></Box>
                    )}
                    {save_problem && <Alert role="alert" severity="warning" sx={{ mx: 2 }} data-geometry-save-problem>{save_problem}</Alert>}
                    {entity && entity_type !== 'inserter' && <DraftFooter dirty={dirty} onCancel={requestClose} onSave={saveDraft} />}
                    {!entity && (
                        <Typography color="text.secondary" variant="body2">Entity not found.</Typography>
                    )}
                </DialogContent>
            </Dialog>
            <DiscardChangesDialog
                open={confirm_open}
                title={`Discard changes to ${title}?`}
                onKeepEditing={() => { pending_route_action.current = null; setConfirmOpen(false); }}
                onDiscard={() => {
                    // Restore the nested prompt into the still-open editor before its own trap returns to the node.
                    flushSync(() => setConfirmOpen(false));
                    onClose();
                }}
            />
        </>
    );
}
