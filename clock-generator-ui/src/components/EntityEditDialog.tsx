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
import { useGameNames } from '../hooks/useGameNames';
import { useMachineFacts } from '../hooks/useMachineFacts';
import type { ChestType } from 'clock-generator/light';
import type {
    BeltFormData,
    ChestFormData,
    DrillFormData,
    InserterFormData,
    MachineFormData,
} from '../hooks/useConfigForm';
import { isBufferChest, isContainerChest, isInfinityChest } from '../hooks/useConfigForm';
import { chestTypeIcon } from '../utils/configForm/formData';
import type { FormLaneFacts } from '../utils/laneFacts';
import type { BufferChestFormData } from '../hooks/useConfigForm';
import type { RecipeInfo } from '../hooks/useSimulationWorker';
import { chestLabel, entityLabel } from '../utils/entityLabel';
import { SELECT_NAMES } from '../utils/a11yLabels';
import type { EntityClickType } from './ConfigFlowDiagram';
import { RecipeNotMadeNote } from './MachineFields';
import { BeltLaneFields, BeltStrategyField, ChestFields, EntityTypeField, MachineSettingsFields } from './EntityFields';
import { DiscardChangesDialog } from './DiscardChangesDialog';
import { DraftFooter } from './DraftFooter';
import { switchedChest } from '../utils/configForm/edits';
import { changedFields, MACHINE_FIELDS, BELT_FIELDS, CHEST_FIELDS, DRILL_FIELDS } from '../utils/inserterDraft';
import { FactorioIcon } from './FactorioIcon';
import { DrillTargetField } from './DrillTargetField';
import type { DrillTargetBuild } from '../utils/drillTarget';
import { OutputChestAlert } from './OutputChestAlert';
import { ItemPickerField } from './ItemPickerField';
import { keyOfRef, refOfKey } from '../utils/itemBridge';
import { MINED_NO_QUALITY } from '../utils/minedItems';
import { useCraftingMachines, useMachineRecipeOptions } from '../hooks/useCraftingMachines';
import { placesResults, recipePatch } from '../utils/machinePrototype';
import { ResultTargetField } from './ResultTargetField';
import { NumberField } from './NumberField';
import { InserterConfigPanel } from './InserterConfigPanel';
import { InserterIcon } from './InserterIcon';
import { MachineFactsAccordion } from './MachineFactsAccordion';
import { BELT_TYPES, DRILL_TYPES, entityTypeLabel } from './entityTypes';
import { DROP_BELT_READ_ONLY, beltGeometryEditProblem, hasImportedBeltDrops } from '../utils/inserterMetadata';
import { speedBonusOfPercent, speedBonusPercent } from '../utils/drillsSection';
import type { OutputTransferGenerationIssue, OutputTransferSummary } from 'clock-generator/browser';
import type { RecipeLookup } from '../worker/types';
import { OutputTransferPanel } from './OutputTransferPanel';

// ---- Props ----

export interface EntityEditDialogProps {
    open: boolean;
    onClose: () => void;
    entityType: EntityClickType | null;
    entityId: number | null;
    machines: MachineFormData[];
    inserters: InserterFormData[];
    belts: BeltFormData[];
    chests: ChestFormData[];
    drills?: DrillFormData[];
    outputTransfers?: readonly OutputTransferSummary[] | null;
    outputGenerationIssues?: OutputTransferGenerationIssue[];
    outputTransfersLoading?: boolean;
    onFixOutput?: (machineId: number, item: string) => void;
    onEditInserter?: (id: number) => void;
    recipeNames: string[];
    itemNames: string[];
    /** The resources a drill can mine: those that are items */
    minedItemNames: string[];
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
    entityIndex,
    build,
    getRecipeInfo,
    minedItemNames,
    outputTransfer,
    outputTransferLoading,
    onEditInserter,
    onUpdate,
}: {
    drill: DrillFormData;
    entityIndex: number;
    build: DrillTargetBuild;
    getRecipeInfo: (name: string) => RecipeInfo | null;
    minedItemNames: string[];
    outputTransfer: OutputTransferSummary | null;
    outputTransferLoading: boolean;
    onEditInserter?: (id: number) => void;
    onUpdate: (index: number, updates: Partial<DrillFormData>) => void;
}) {
    const { itemLabel } = useGameNames();
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <EntityTypeField label="Drill Type" value={drill.type} options={DRILL_TYPES}
                inputAriaLabel={SELECT_NAMES.drillType} nameOf={value => entityTypeLabel(value, itemLabel)}
                onChange={type => onUpdate(entityIndex, { type: type as DrillFormData['type'] })} sx={{ width: '100%' }} />

            <ItemPickerField value={refOfKey(drill.mined_item_name)} options={minedItemNames} label="Mined Resource"
                inputAriaLabel={`Mined Resource, ${entityLabel('drill', drill.id)}`} clearable={false} noQuality={MINED_NO_QUALITY}
                onChange={value => { if (value) onUpdate(entityIndex, { mined_item_name: keyOfRef(value) }); }} />

            <NumberField
                label="Mining speed bonus (%)"
                value={speedBonusPercent(drill.speed_bonus)}
                onValueChange={(val) => onUpdate(entityIndex, { speed_bonus: speedBonusOfPercent(val ?? 0) })}
                min={0}
                step={10}
                defaultValue={0}
                size="small"
            />

            <OutputTransferPanel summary={outputTransfer} chests={build.chests} inserters={build.inserters} belts={build.belts} fallbackItems={drill.mined_item_name ? [drill.mined_item_name] : []} loading={outputTransferLoading} onEditInserter={onEditInserter}
                control={<DrillTargetField drill={drill} build={build} getRecipeInfo={getRecipeInfo} sx={{ width: '100%', mb: 1 }}
                    onChange={target => onUpdate(entityIndex, { target })} />} />
        </Box>
    );
}

// ---- Main dialog ----

export function EntityEditDialog({
    open,
    onClose,
    entityType,
    entityId,
    machines,
    inserters,
    belts,
    chests,
    drills,
    recipeNames,
    itemNames,
    minedItemNames,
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
    outputTransfers,
    outputGenerationIssues = [],
    outputTransfersLoading = false,
    onFixOutput,
    onEditInserter,
    laneFactsOf,
    copies = 1,
}: EntityEditDialogProps) {
    const { itemLabel } = useGameNames();
    const geometryHelpId = useId();
    const { entity, entityIndex, title, iconName } = useMemo(() => {
        if (!entityType || entityId === null) {
            return { entity: null, entityIndex: -1, title: '', iconName: '' };
        }
        switch (entityType) {
            case 'machine': {
                const idx = machines.findIndex(m => m.id === entityId);
                if (idx === -1) return { entity: null, entityIndex: -1, title: '', iconName: '' };
                const m = machines[idx];
                return { entity: m, entityIndex: idx, title: entityLabel('machine', m.id), iconName: m.recipe || 'assembling-machine-3' };
            }
            case 'belt': {
                const idx = belts.findIndex(b => b.id === entityId);
                if (idx === -1) return { entity: null, entityIndex: -1, title: '', iconName: '' };
                const b = belts[idx];
                return { entity: b, entityIndex: idx, title: entityLabel('belt', b.id), iconName: b.type };
            }
            case 'chest': {
                const idx = chests.findIndex(c => c.id === entityId);
                if (idx === -1) return { entity: null, entityIndex: -1, title: '', iconName: '' };
                const c = chests[idx];
                return { entity: c, entityIndex: idx, title: chestLabel(c), iconName: chestTypeIcon(c.type) };
            }
            case 'inserter': {
                const idx = inserters.findIndex(i => i.id === entityId);
                if (idx === -1) return { entity: null, entityIndex: -1, title: '', iconName: '' };
                const ins = inserters[idx];
                return { entity: ins, entityIndex: idx, title: entityLabel('inserter', ins.id), iconName: 'stack-inserter' };
            }
            case 'drill': {
                const idx = (drills ?? []).findIndex(d => d.id === entityId);
                if (idx === -1) return { entity: null, entityIndex: -1, title: '', iconName: '' };
                const d = (drills ?? [])[idx];
                return { entity: d, entityIndex: idx, title: entityLabel('drill', d.id), iconName: d.type };
            }
        }
    }, [entityType, entityId, machines, inserters, belts, chests, drills]);
    const drillTargetBuild = useMemo(() => ({ machines, belts, chests, inserters, drills: drills ?? [] }), [machines, belts, chests, inserters, drills]);

    const handleDelete = () => {
        if (entityIndex === -1) return;
        switch (entityType) {
            case 'machine': onDeleteMachine?.(entityIndex); break;
            case 'inserter': onDeleteInserter?.(entityIndex); break;
            case 'belt': onDeleteBelt?.(entityIndex); break;
            case 'chest': onDeleteChest?.(entityIndex); break;
            case 'drill': onDeleteDrill?.(entityIndex); break;
        }
        onClose();
    };

    const canDelete = entityType && entityIndex !== -1 && (
        (entityType === 'machine' && !!onDeleteMachine) ||
        (entityType === 'inserter' && !!onDeleteInserter) ||
        (entityType === 'belt' && !!onDeleteBelt) ||
        (entityType === 'chest' && !!onDeleteChest) ||
        (entityType === 'drill' && !!onDeleteDrill)
    );

    // Each opening starts from the current saved entity.
    const [inserterDirty, setInserterDirty] = useState(false);
    // the inserter as its draft stands: the title icon shows a picked kind and quality before Save
    const [inserterDraft, setInserterDraft] = useState<InserterFormData | null>(null);
    const [savedDraft, setDraft] = useState(entity);
    // the render that opens the dialog runs to its end before the reset below takes effect: it reads the entity it opens,
    // never the last opening's draft (a machine's draft read as a belt's has no lanes)
    let draft = savedDraft;
    const craftingMachines = useCraftingMachines();
    const machineRecipes = useMachineRecipeOptions(entityType === 'machine' ? (draft as MachineFormData | null)?.prototype : undefined, recipeNames);
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [saveProblem, setSaveProblem] = useState<string | null>(null);
    const pendingRouteAction = useRef<(() => void) | null>(null);
    const routeActionFrame = useRef<number | null>(null);
    useEffect(() => () => {
        if (routeActionFrame.current !== null) cancelAnimationFrame(routeActionFrame.current);
    }, []);
    // each opening gets a fresh panel: one reopened while the last closing fades out must not keep that draft
    const [openCount, setOpenCount] = useState(0);
    const [wasOpen, setWasOpen] = useState(open);
    if (open !== wasOpen) {
        setWasOpen(open);
        if (open) {
            setOpenCount((count) => count + 1);
            setDraft(entity);
            draft = entity;
            setInserterDirty(false);
            setConfirmOpen(false);
            setSaveProblem(null);
        }
    }
    const requestClose = () => {
        // a closing dialog (its fade-out) has nothing left to ask about
        if (!open) return;
        pendingRouteAction.current = null;
        if (dirty) {
            setConfirmOpen(true);
        } else {
            onClose();
        }
    };

    const edits = useMemo(() => {
        if (!entity || !draft) return {};
        switch (entityType) {
            case 'machine': return changedFields(draft as MachineFormData, entity as MachineFormData, MACHINE_FIELDS);
            case 'belt': return changedFields(draft as BeltFormData, entity as BeltFormData, BELT_FIELDS);
            case 'drill': return changedFields(draft as DrillFormData, entity as DrillFormData, DRILL_FIELDS);
            case 'chest': {
                const chest = (value: ChestFormData) => ({ ...value, remove_unfiltered_items: isInfinityChest(value) ? value.remove_unfiltered_items : undefined, storage_size: isBufferChest(value) ? value.storage_size : undefined });
                // a car, a tank, a wagon or a silo: every field it has, or the chest it was switched from had
                if (isContainerChest(draft as ChestFormData) || isContainerChest(entity as ChestFormData)) {
                    const keys = [...new Set([...Object.keys(draft), ...Object.keys(entity)])]
                        .filter(key => key !== '_uuid' && key !== '_chest_settings') as (keyof ChestFormData)[];
                    return changedFields(draft as ChestFormData, entity as ChestFormData, keys);
                }
                type Fields = Record<(typeof CHEST_FIELDS)[number], unknown>;
                return changedFields(chest(draft as ChestFormData) as unknown as Fields, chest(entity as ChestFormData) as unknown as Fields, CHEST_FIELDS) as Partial<BufferChestFormData>;
            }
            default: return {};
        }
    }, [draft, entity, entityType]);
    const dirty = entityType === 'inserter' ? inserterDirty : Object.keys(edits).length > 0;
    const requestRouteAction = (action: () => void) => {
        if (!open) return;
        pendingRouteAction.current = action;
        if (dirty) setConfirmOpen(true);
        else onClose();
    };
    const updateDraft = (_index: number, updates: object) => {
        setSaveProblem(null);
        setDraft(d => d ? { ...d, ...updates } : d);
    };
    const updateDrillDraft = (index: number, updates: Partial<DrillFormData>) => {
        const savedTarget = (entity as DrillFormData | null)?.target;
        const target = updates.target;
        if (target && savedTarget?.type === target.type && savedTarget.id === target.id) {
            updateDraft(index, { ...updates, target: savedTarget });
        } else {
            updateDraft(index, updates);
        }
    };
    const saveDraft = () => {
        if (!draft || !entity) return;
        if (entityType === 'belt') {
            const problem = beltGeometryEditProblem(inserters, entity as BeltFormData, edits as Partial<BeltFormData>);
            if (problem) {
                setSaveProblem(`${title}: ${problem}`);
                return;
            }
        }
        switch (entityType) {
            case 'machine':
                onPatchMachine(entityIndex, Object.fromEntries(MACHINE_FIELDS.filter(field => field in edits)
                    .map(field => [field, (draft as MachineFormData)[field]])) as Partial<MachineFormData>);
                break;
            case 'belt': onUpdateBelt(entityIndex, edits as Partial<BeltFormData>); break;
            case 'drill': onUpdateDrill?.(entityIndex, edits as Partial<DrillFormData>); break;
            case 'chest': {
                const chest = draft as ChestFormData;
                if (chest.type !== (entity as ChestFormData).type) onSwitchChestType(entityIndex, chest.type);
                // a car, a tank, a wagon or a silo, or a chest switched to or from one, is saved as the draft has it
                const container = isContainerChest(chest) || isContainerChest(entity as ChestFormData);
                const rest = (container ? { ...chest } : { ...edits }) as Partial<ChestFormData>;
                delete rest.type;
                delete rest._uuid;
                onUpdateChest(entityIndex, rest);
                break;
            }
        }
        onClose();
    };

    const machineEntity = draft && entityType === 'machine' ? draft as MachineFormData : null;
    const { facts: machineFacts, error: machineFactsError, updating: machineFactsUpdating } = useMachineFacts(
        machineEntity ?? { recipe: '', productivity: 0, crafting_speed: 1 }, open);
    const savedMachine = entityType === 'machine' ? entity as MachineFormData | null : null;
    const routesMatchDraft = machineEntity && savedMachine && Object.keys(changedFields(machineEntity, savedMachine,
        ['recipe', 'recipe_quality', 'use_recipe_quality', 'prototype', 'result_target'])).length === 0;

    return (
        <>
            <Dialog
                open={open}
                onClose={requestClose}
                // Let the modal release focus and finish its React commit before
                // navigating to another editor or an item repair.
                slotProps={{ transition: { onEnter: () => {
                    pendingRouteAction.current = null;
                    if (routeActionFrame.current !== null) cancelAnimationFrame(routeActionFrame.current);
                    routeActionFrame.current = null;
                }, onExited: () => {
                    const action = pendingRouteAction.current;
                    pendingRouteAction.current = null;
                    if (action) routeActionFrame.current = requestAnimationFrame(() => {
                        routeActionFrame.current = null;
                        action();
                    });
                } } }}
                // it edits an entity by its place in the list, which an Undo could move: it withdraws the offer
                data-edits-build=""
                maxWidth={entityType === 'inserter' ? 'md' : 'sm'}
                fullWidth
                PaperProps={{ sx: { bgcolor: 'background.paper' } }}
                // named by the title text, not by the title bar with its buttons
                aria-labelledby="entity-edit-title"
            >            <DialogTitle id="entity-edit-bar" sx={{ display: 'flex', alignItems: 'center', gap: 1.5, pr: 1, pb: 1 }}>
                    {entityType === 'inserter' && entity
                        ? <InserterIcon value={inserterDraft?._uuid === (entity as InserterFormData)._uuid ? inserterDraft : entity as InserterFormData} size={28} />
                        : iconName && <FactorioIcon name={iconName} recipe={entityType === 'machine'} size={28} alt="" />}
                    <Typography id="entity-edit-title" variant="h6" component="span" sx={{ flex: 1 }}>
                        {title}
                    </Typography>
                    {canDelete && (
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
                <DialogContent sx={{ p: 0, scrollPaddingBottom: 72 }}>
                    {machineEntity && (
                        <Box sx={{ p: 2 }}>
                            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                <ItemPickerField kind="recipe" options={machineRecipes.options} searchOnlyIds={machineRecipes.searchOnly} value={machineEntity.recipe || null}
                                    onChange={value => updateDraft(entityIndex, recipePatch(machineEntity, value || '', craftingMachines))}
                                    label="Recipe" inputAriaLabel="Recipe" allowCustom />
                                <RecipeNotMadeNote machine={machineEntity} sx={{ mt: -1 }} />
                                <OutputTransferPanel
                                    summary={routesMatchDraft
                                        ? outputTransfers?.find(transfer => transfer.source.type === 'machine' && transfer.source.id === entityId) ?? null : null}
                                    chests={chests} inserters={inserters} belts={belts} facts={machineFactsUpdating ? null : machineFacts}
                                    fallbackItems={getRecipeInfo(machineEntity.recipe, machineEntity)?.results ?? []} loading={Boolean(routesMatchDraft && outputTransfersLoading)}
                                    generationIssues={routesMatchDraft ? outputGenerationIssues.filter(issue => issue.machine_id === entityId) : []}
                                    onFix={onFixOutput ? item => requestRouteAction(() => onFixOutput(entityId ?? 0, item)) : undefined}
                                    onEditInserter={onEditInserter ? id => requestRouteAction(() => onEditInserter(id)) : undefined}
                                    control={placesResults(machineEntity, craftingMachines) ? <ResultTargetField machine={machineEntity} machineLabel={title}
                                        build={drillTargetBuild} getRecipeInfo={getRecipeInfo} sx={{ width: '100%', mb: 1 }}
                                        onChange={result_target => updateDraft(entityIndex, { result_target })} /> : undefined} />
                                <MachineSettingsFields machine={machineEntity} dialog
                                    onChange={(field, value) => updateDraft(entityIndex, { [field]: value })}
                                    onPatch={patch => updateDraft(entityIndex, patch)} />
                            </Box>
                            {machineEntity.recipe && (
                                <MachineFactsAccordion machineId={entityId ?? 0} facts={machineFactsUpdating ? null : machineFacts} error={machineFactsError} headingLevel={3} />
                            )}
                        </Box>
                    )}
                    {draft && entityType === 'belt' && (
                        <Box sx={{ p: 2, display: 'flex', flexDirection: 'column', gap: 2 }}>
                            {hasImportedBeltDrops(inserters, draft.id) && <Typography id={geometryHelpId} variant="body2">{DROP_BELT_READ_ONLY}</Typography>}
                            <EntityTypeField label="Belt Type" value={(draft as BeltFormData).type} options={BELT_TYPES}
                                readOnly={hasImportedBeltDrops(inserters, draft.id)}
                                describedBy={hasImportedBeltDrops(inserters, draft.id) ? geometryHelpId : undefined}
                                inputAriaLabel={SELECT_NAMES.beltType} nameOf={value => entityTypeLabel(value, itemLabel)}
                                onChange={type => updateDraft(entityIndex, { type })} sx={{ width: '100%' }} />
                            <BeltStrategyField belt={draft as BeltFormData} dialog onChange={update => updateDraft(entityIndex, update)} />
                            <BeltLaneFields belt={draft as BeltFormData} itemNames={itemNames} readOnly={hasImportedBeltDrops(inserters, draft.id)} dialog
                                facts={laneFactsOf?.(draft as BeltFormData) ?? null} copies={copies}
                                onChange={update => updateDraft(entityIndex, update)} />
                        </Box>
                    )}
                    {draft && entityType === 'chest' && (
                        <Box sx={{ p: 2 }}>
                            <OutputChestAlert chests={[draft as ChestFormData]} inserters={inserters} belts={belts} focusTargets={false}
                                onEnableRemoval={() => updateDraft(entityIndex, { remove_unfiltered_items: true })}
                                onSwitchType={(_index, type) => setDraft(d => switchedChest(d as ChestFormData, type, true))} />
                            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                <ChestFields chest={draft as ChestFormData} itemNames={itemNames} dialog
                                    onChange={update => updateDraft(entityIndex, update)}
                                    onSwitchType={type => setDraft(d => switchedChest(d as ChestFormData, type))} />
                            </Box></Box>
                    )}
                    {entity && entityType === 'inserter' && (
                        <InserterConfigPanel
                            key={`${entityId}-${openCount}`}
                            inserter={entity as InserterFormData}
                            entityIndex={entityIndex}
                            machines={machines}
                            inserters={inserters}
                            belts={belts}
                            chests={chests}
                            drills={drills}
                            itemNames={itemNames}
                            getRecipeInfo={getRecipeInfo}
                            onUpdate={onUpdateInserter}
                            onClose={onClose}
                            onDirtyChange={setInserterDirty}
                            onDraftChange={setInserterDraft}
                            onCancel={requestClose}
                        />
                    )}
                    {draft && entityType === 'drill' && onUpdateDrill && (
                        <Box sx={{ p: 2 }}><DrillEditSection
                            drill={draft as DrillFormData}
                            entityIndex={entityIndex}
                            build={drillTargetBuild}
                            getRecipeInfo={getRecipeInfo}
                            minedItemNames={minedItemNames}
                            outputTransfer={entity && JSON.stringify((draft as DrillFormData).target) === JSON.stringify((entity as DrillFormData).target)
                                && (draft as DrillFormData).mined_item_name === (entity as DrillFormData).mined_item_name
                                ? outputTransfers?.find(transfer => transfer.source.type === 'drill' && transfer.source.id === entityId) ?? null : null}
                            outputTransferLoading={outputTransfersLoading}
                            onEditInserter={onEditInserter ? id => requestRouteAction(() => onEditInserter(id)) : undefined}
                            onUpdate={updateDrillDraft}
                        /></Box>
                    )}
                    {saveProblem && <Alert role="alert" severity="warning" sx={{ mx: 2 }} data-geometry-save-problem>{saveProblem}</Alert>}
                    {entity && entityType !== 'inserter' && <DraftFooter dirty={dirty} onCancel={requestClose} onSave={saveDraft} />}
                    {!entity && (
                        <Typography color="text.secondary" variant="body2">Entity not found.</Typography>
                    )}
                </DialogContent>
            </Dialog>
            <DiscardChangesDialog
                open={confirmOpen}
                title={`Discard changes to ${title}?`}
                onKeepEditing={() => { pendingRouteAction.current = null; setConfirmOpen(false); }}
                onDiscard={() => {
                    // Restore the nested prompt into the still-open editor before its own trap returns to the node.
                    flushSync(() => setConfirmOpen(false));
                    onClose();
                }}
            />
        </>
    );
}
