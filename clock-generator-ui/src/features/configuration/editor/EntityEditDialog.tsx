import { EditingDialog } from '@/controls/AppDialog';
import type { SelectorEntityType } from '@/utils/entitySelector';
import { FactorioIcon, ItemIcon } from '@/controls/FactorioIcon';
import { sameItem, sameRecipe, entityLabel, withoutPastedBuild } from "clock-generator/light";
import Close from '@mui/icons-material/Close';
import DeleteOutline from '@mui/icons-material/DeleteOutlineOutlined';
import {
    Alert,
    Box,
    DialogContent,
    DialogTitle,
    IconButton,
    Typography,
} from '@mui/material';
import { useLayoutEffect, useMemo, useState } from 'react';
import { afterFocusRelease } from '../useConfigurationFocus';
import type { ConfigurationState } from '../configurationTypes';
import { ConfigurationStateContext, useConfigurationActions, useConfigurationState } from '../useConfiguration';
import { flushSync } from 'react-dom';
import { useGameNames } from '@/hooks/useGameNames';
import { useAnnounce } from '@/hooks/useMessages';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { placesResults } from '@/utils/machinePrototype';
import type { ChestType } from 'clock-generator/light';
import {
    isContainerChest,
    beltStrategyUpdate,
    chestTypeIcon,
    type BeltFormData,
    type ChestFormData,
    type DrillFormData,
    type InserterFormData,
    type MachineFormData,
} from '@/utils/configForm/formData';
import { chestLabel } from '@/utils/entityLabel';
import { SELECT_NAMES } from '@/utils/a11yLabels';
import { ChestFields, EntityTypeField } from '@/components/fields/EntityFields';
import { BeltEditSection } from './belts/BeltsForm';
import { MachineRecipeField, MachineSettingsFields, RecipeNotMadeNote } from '@/components/fields/MachineFields';
import { MachineFactsAccordion } from '@/components/fields/MachineFactsAccordion';
import { hasAutomaticFuel, machineOutputRoutes, useFuelledMachineFacts, useMachineRowFuels } from './machines/machineDetails';
import { patchMachine as withMachinePatch } from './machines/machineEdits';
import { ResultTargetField } from '@/components/ResultTargetField';
import { DiscardChangesDialog } from '@/components/DiscardChangesDialog';
import { DraftFooter } from './DraftFooter';
import { formDataToConfig } from '@/utils/configForm/configMapping';
import { removalOf, switchedChest } from '@/utils/configForm/edits';
import { changedFields, useDraftFields } from './useDraftFields';
import { DrillTargetField } from '@/components/fields/DrillTargetField';
import type { DrillTargetBuild } from '@/utils/drillTarget';
import { OutputChestAlert } from '@/components/OutputChestAlert';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { MINED_NO_QUALITY } from '@/utils/minedItems';
import { DrillSpeedField } from '@/components/fields/DrillSpeedField';
import { InserterConfigPanel } from './inserters/InserterConfigPanel';
import { useInserterRule } from '@/components/fields/useInserterRule';
import { enableControlOverrideChanged } from '@/utils/enableControlDraft';
import { blockedSummaryOf } from '@/utils/ruleProblems';
import { InserterIcon } from '@/components/InserterIcon';
import { DRILL_TYPES, entityTypeLabel } from '@/components/entityTypes';
import { beltGeometryEditProblem } from '@/utils/inserterMetadata';
import type { OutputTransferSummary } from 'clock-generator/browser';
import type { RecipeLookup } from '@/worker/types';
import { OutputTransferPanel } from '@/components/OutputTransferPanel';

// ---- Props ----

/** The dialog edits the build of the nearest Configuration provider; its opener says which entity, and when */
interface EntityEditDialogProps {
    open: boolean;
    onClose: () => void;
    entity_type: SelectorEntityType | null;
    entity_id: number | null;
    /** Told just before the entity is deleted, which renumbers the rest of its kind */
    onDelete?: () => void;
}

// ---- Drill section ----

function DrillEditSection({
    drill,
    build,
    getRecipeInfo,
    mined_item_names,
    output_transfer,
    output_transfer_loading,
    onEditInserter,
    onUpdate,
}: {
    drill: DrillFormData;
    build: DrillTargetBuild;
    getRecipeInfo: RecipeLookup;
    mined_item_names: string[];
    output_transfer: OutputTransferSummary | null;
    output_transfer_loading: boolean;
    onEditInserter: (id: number) => void;
    onUpdate: (updates: Partial<DrillFormData>) => void;
}) {
    const { itemLabel } = useGameNames();
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <EntityTypeField label="Drill Type" value={drill.type} options={DRILL_TYPES}
                input_aria_label={SELECT_NAMES.drillType} nameOf={value => entityTypeLabel(value, itemLabel)}
                onChange={type => onUpdate({ type: type as DrillFormData['type'] })} sx={{ width: '100%' }} />

            <ItemPickerField value={drill.mined_item_name} options={mined_item_names} label="Mined Resource"
                input_aria_label={`Mined Resource, ${entityLabel('drill', drill.id)}`} clearable={false} no_quality={MINED_NO_QUALITY}
                onChange={value => { if (value) onUpdate({ mined_item_name: value }); }} />

            <DrillSpeedField value={drill.speed_bonus} onChange={speed_bonus => onUpdate({ speed_bonus })} />

            <OutputTransferPanel summary={output_transfer} chests={build.chests} inserters={build.inserters} belts={build.belts} fallback_items={drill.mined_item_name ? [drill.mined_item_name] : []} loading={output_transfer_loading} onEditInserter={onEditInserter}
                control={<DrillTargetField drill={drill} build={build} getRecipeInfo={getRecipeInfo} sx={{ width: '100%', mb: 1 }}
                    onChange={target => onUpdate({ target })} />} />
        </Box>
    );
}

// ---- Main dialog ----

export function EntityEditDialog({ open, onClose, entity_type, entity_id, onDelete }: EntityEditDialogProps) {
    const current_page = useConfigurationState();
    // The page as it was when Delete was pressed: the dialog shows the deleted entity until it has faded out, while the
    // page's rows are without it and the next one may have its number
    const [page_before_delete, setPageBeforeDelete] = useState<ConfigurationState | null>(null);
    if (open && page_before_delete) setPageBeforeDelete(null);
    const page = page_before_delete ?? current_page;
    const {
        config: { machines, inserters, belts, chests, setpoint: { copies } }, drill_configs: drills, recipe_names,
        item_names_composite: item_names, mined_item_names, getRecipeInfo, laneFactsOf,
        output_transfers, output_generation_issues, output_transfers_loading,
    } = page;
    const { patchMachine, updateInserter, updateBelt, updateChest, updateDrill, undoable, fixOutputRoute, editOutputInserter } = useConfigurationActions();
    const announce = useAnnounce();
    const crafting_machines = useCraftingMachines();
    const { entity, entityIndex, title, iconName } = useMemo(() => {
        const missing = { entity: null, entityIndex: -1, title: '', iconName: '' };
        if (!entity_type || entity_id === null) return missing;

        const findRow = <T extends { id: number }>(rows: readonly T[], icon: (row: T) => string, label?: (row: T) => string) => {
            const index = rows.findIndex(row => row.id === entity_id);
            if (index === -1) return missing;
            const row = rows[index];
            return { entity: row, entityIndex: index, title: label ? label(row) : entityLabel(entity_type, row.id), iconName: icon(row) };
        };
        switch (entity_type) {
            case 'machine': return findRow(machines, row => row.recipe?.name ?? 'assembling-machine-3');
            case 'belt': return findRow(belts, row => row.type);
            case 'chest': return findRow(chests, row => chestTypeIcon(row.type), chestLabel);
            case 'inserter': return findRow(inserters, () => 'stack-inserter');
            case 'drill': return findRow(drills, row => row.type);
        }
    }, [entity_type, entity_id, machines, inserters, belts, chests, drills]);
    const drill_target_build = useMemo(() => ({ machines, belts, chests, inserters, drills }), [machines, belts, chests, inserters, drills]);
    const deleteEntity = () => {
        // a dialog that fades out still has the button, and its row may be gone
        if (!open || !entity_type) return;
        const remove = {
            machine: undoable.removeMachine, belt: undoable.removeBelt, chest: undoable.removeChest,
            inserter: undoable.removeInserter, drill: undoable.removeDrill,
        }[entity_type];
        setPageBeforeDelete(page);
        onDelete?.();
        remove(entityIndex);
        onClose();
    };

    // Each opening starts from the current saved entity.
    const saved_chest = entity_type === 'chest' ? entity as ChestFormData | null : null;
    const saved_inserter = entity_type === 'inserter' ? entity as InserterFormData | null : null;
    const opening = open && entity ? `${saved_chest?.type ?? entity_type}:${entity._uuid}` : null;
    const [open_count, setOpenCount] = useState(0);
    // Keep the draft of an inserter or a deleted entity through the closing transition, then reset with the panel on reopen.
    const draft_key = entity && (open || page_before_delete || saved_inserter) ? `${open_count}:${entity._uuid}` : null;
    // A switch changes the shape of the row. Compare against the same conversion Save will apply.
    const [switched, setSwitched] = useState<ChestType | null>(null);
    const chest_base = useMemo(() => saved_chest && switched ? switchedChest(saved_chest, switched) : saved_chest, [saved_chest, switched]);
    const base = chest_base ?? entity;
    const { fields, update, replace } = useDraftFields(base, draft_key);
    const edits = useMemo(() => {
        // Normal still clears export rates that arrive after the choice, before Save.
        if (entity_type !== 'belt' || !base || !('strategy' in fields) || fields.strategy !== undefined || 'lanes' in fields) return fields;
        const belt = base as BeltFormData;
        return belt.lanes.some(lane => lane.consumption_per_second !== undefined) ? { ...fields, ...beltStrategyUpdate(belt, 'normal') } : fields;
    }, [entity_type, base, fields]);
    // An inactive chest setting follows the latest row unless it too was edited before switching.
    const memory = useDraftFields<NonNullable<ChestFormData['_chest_settings']>>(chest_base?._chest_settings ?? {}, draft_key);
    const draft = useMemo(() => base && {
        ...base, ...edits, ...(chest_base && switched && { _chest_settings: { ...chest_base._chest_settings, ...memory.fields } }),
    } as typeof entity, [base, edits, chest_base, switched, memory.fields]);
    const inserter_rule = useInserterRule(saved_inserter?.overrides?.enable_control, draft_key);
    const [inserter_tab, setInserterTab] = useState(0);
    const [reveal_problems, setRevealProblems] = useState(0);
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
    const [confirm_open, setConfirmOpen] = useState(false);
    const [save_problem, setSaveProblem] = useState<string | null>(null);
    const [route, setRoute] = useState<(() => void) | null>(null);
    const [exited, setExited] = useState(false);
    useLayoutEffect(() => {
        if (!open && route) return afterFocusRelease(exited, route, () => setRoute(null));
    }, [open, route, exited]);
    // each opening gets a fresh panel: one reopened while the last closing fades out must not keep that draft
    const [previous_opening, setPreviousOpening] = useState(opening);
    if (opening !== previous_opening) {
        setPreviousOpening(opening);
        if (open) {
            setOpenCount((count) => count + 1);
            setSwitched(null);
            setInserterTab(0);
            setRevealProblems(0);
            setConfirmOpen(false);
            setSaveProblem(null);
        }
    }

    const config_dirty = Object.keys(edits).length > 0;
    const type_changed = switched && saved_chest && switched !== saved_chest.type;
    const dirty = !!type_changed || config_dirty || (entity_type === 'inserter' && inserter_rule.dirty);
    const closeOrConfirm = (nextRoute: (() => void) | null = null) => {
        // a closing dialog (its fade-out) has nothing left to ask about
        if (!open) return;
        setRoute(() => nextRoute);
        if (dirty) setConfirmOpen(true);
        else onClose();
    };
    const requestClose = () => closeOrConfirm();
    const updateDraft = (updates: object) => {
        setSaveProblem(null);
        update(updates);
    };
    const updateDrillDraft = (updates: Partial<DrillFormData>) => {
        const saved_target = (entity as DrillFormData | null)?.target;
        const target = updates.target;
        if (target && saved_target?.type === target.type && saved_target.id === target.id) {
            updateDraft({ ...updates, target: saved_target });
        } else {
            updateDraft(updates);
        }
    };
    const saveDraft = () => {
        if (!open || !draft || !entity) return;
        if (entity_type === 'belt') {
            const problem = beltGeometryEditProblem(inserters, entity as BeltFormData, edits as Partial<BeltFormData>);
            if (problem) {
                setSaveProblem(`${title}: ${problem}`);
                return;
            }
        }
        switch (entity_type) {
            case 'machine': patchMachine(entityIndex, edits as Partial<MachineFormData>); break;
            case 'belt': updateBelt(entityIndex, edits as Partial<BeltFormData>); break;
            case 'drill': updateDrill(entityIndex, edits as Partial<DrillFormData>); break;
            case 'inserter': {
                const { problems, override } = inserter_rule.rule;
                // A rule with problems is not saved: show the override tab, focus the first problem, and say why.
                if (problems.length > 0) {
                    flushSync(() => {
                        setInserterTab(1);
                        setRevealProblems(count => count + 1);
                    });
                    document.getElementById(problems[0].field_id)?.focus();
                    announce(blockedSummaryOf(problems));
                    return;
                }
                // A change in the text alone (00 for 0) must not replace a captured rule.
                if (enableControlOverrideChanged(override, saved_inserter?.overrides?.enable_control)) {
                    updateInserter(entityIndex, { ...edits as Partial<InserterFormData>, overrides: { enable_control: override } });
                } else if (config_dirty) {
                    updateInserter(entityIndex, edits as Partial<InserterFormData>);
                }
                break;
            }
            case 'chest': {
                const chest = draft as ChestFormData;
                if (type_changed) undoable.switchChestType(entityIndex, chest.type);
                // Container settings live across type switches but never dirty the visible fields on their own.
                const remember = (type_changed || isContainerChest(chest)) && Object.keys(memory.fields).length > 0;
                if (remember || config_dirty) updateChest(entityIndex, {
                    ...edits as Partial<ChestFormData>, ...(remember && { _chest_settings: chest._chest_settings }),
                });
                break;
            }
        }
        onClose();
    };

    const machine_entity = draft && entity_type === 'machine' ? draft as MachineFormData : null;
    // The engine picks an automatic fuel from the build as Save would leave it.
    const draft_config = useMemo(() => entity_type === 'machine' && Object.keys(edits).length > 0
        ? withoutPastedBuild(formDataToConfig(withMachinePatch(page.config, entityIndex, edits as Partial<MachineFormData>)))
        : page.engine_config, [entity_type, edits, page.config, page.engine_config, entityIndex]);
    const machine_facts_shown = open || page_before_delete !== null;
    const automatic_fuel = machine_entity !== null && hasAutomaticFuel(machine_entity, crafting_machines);
    const row_fuels = useMachineRowFuels(draft_config, machine_facts_shown && automatic_fuel);
    const { facts: machine_facts, error: machine_facts_error, updating: machine_facts_updating } = useFuelledMachineFacts(
        machine_entity, automatic_fuel ? row_fuels : undefined, machine_facts_shown);
    const saved_machine = entity_type === 'machine' ? entity as MachineFormData | null : null;
    // The saved routes describe this draft only while it keeps the recipe, machine and result target.
    const routes_match_draft = machine_entity && saved_machine && sameRecipe(machine_entity.recipe, saved_machine.recipe)
        && Object.keys(changedFields(machine_entity, saved_machine, ['prototype', 'result_target'])).length === 0;
    const machine_routes = routes_match_draft ? machineOutputRoutes(output_transfers, output_generation_issues, entity_id) : { transfer: null, issues: [] };

    return (
        <ConfigurationStateContext value={page}>
            <EditingDialog
                open={open}
                onClose={requestClose}
                // Let the modal release focus and finish its React commit before
                // navigating to another editor or an item repair.
                slotProps={{
                    paper: { sx: { bgcolor: 'background.paper' } },
                    transition: {
                        onEnter: () => { setRoute(null); setExited(false); },
                        onExited: () => setExited(true),
                    },
                }}
                maxWidth={entity_type === 'inserter' ? 'md' : 'sm'}
                fullWidth
                // named by the title text, not by the title bar with its buttons
                aria-labelledby="entity-edit-title"
            >            <DialogTitle id="entity-edit-bar" sx={{ display: 'flex', alignItems: 'center', gap: 1.5, pr: 1, pb: 1 }}>
                    {entity_type === 'inserter' && draft
                        ? <InserterIcon value={draft as InserterFormData} size={28} />
                        : machine_entity?.recipe ? <ItemIcon item={machine_entity.recipe} recipe size={28} alt="" />
                            : iconName && <FactorioIcon name={iconName} size={28} alt="" />}
                    <Typography id="entity-edit-title" variant="h6" component="span" sx={{ flex: 1 }}>
                        {title}
                    </Typography>
                    {entity && (
                        <IconButton onClick={deleteEntity} size="small" aria-label="Delete entity" color="error">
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
                                <MachineRecipeField machine={machine_entity} recipe_names={recipe_names} input_aria_label="Recipe"
                                    onPatch={updateDraft} />
                                <RecipeNotMadeNote machine={machine_entity} sx={{ mt: -1 }} />
                                <OutputTransferPanel
                                    summary={machine_routes.transfer}
                                    chests={chests} inserters={inserters} belts={belts} facts={machine_facts_updating ? null : machine_facts}
                                    fallback_items={machine_entity.recipe ? getRecipeInfo(machine_entity.recipe)?.results ?? [] : []} loading={Boolean(routes_match_draft && output_transfers_loading)}
                                    generation_issues={machine_routes.issues}
                                    onFix={item => closeOrConfirm(() => fixOutputRoute(machine_entity.id, item))}
                                    onEditInserter={id => closeOrConfirm(() => editOutputInserter(id))}
                                    control={placesResults(machine_entity, crafting_machines) ? <ResultTargetField machine={machine_entity} machine_label={title}
                                        build={drill_target_build} getRecipeInfo={getRecipeInfo} sx={{ width: '100%', mb: 1 }}
                                        onChange={result_target => updateDraft({ result_target })} /> : undefined} />
                                <MachineSettingsFields machine={machine_entity} dialog
                                    onChange={(field, value) => updateDraft({ [field]: value })}
                                    onPatch={updateDraft} />
                            </Box>
                            {machine_entity.recipe && (
                                <MachineFactsAccordion machine_id={machine_entity.id} facts={machine_facts_updating ? null : machine_facts} error={machine_facts_error} heading_level={3} />
                            )}
                        </Box>
                    )}
                    {draft && entity_type === 'belt' && <BeltEditSection belt={draft as BeltFormData} inserters={inserters} item_names={item_names}
                        facts={laneFactsOf(draft as BeltFormData)} copies={copies} onChange={updateDraft} />}
                    {draft && entity_type === 'chest' && (
                        <Box sx={{ p: 2 }}>
                            <OutputChestAlert chests={[draft as ChestFormData]} inserters={inserters} belts={belts} focus_targets={false}
                                suppliers={{ machines, belts, chests, inserters, drills, getRecipeInfo }}
                                onEnableRemoval={() => updateDraft(removalOf(draft as ChestFormData))}
                                onSwitchType={(_index, type) => switchDraft(type, true)} />
                            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                <ChestFields chest={draft as ChestFormData} item_names={item_names} dialog
                                    onChange={updateDraft}
                                    onSwitchType={type => switchDraft(type)} />
                            </Box></Box>
                    )}
                    {draft && entity_type === 'inserter' && (
                        <InserterConfigPanel
                            inserter={entity as InserterFormData}
                            draft={draft as InserterFormData}
                            config_dirty={config_dirty}
                            rule_dirty={inserter_rule.dirty}
                            rule_revision={inserter_rule.revision}
                            active_tab={inserter_tab}
                            reveal_problems={reveal_problems}
                            onChange={updateDraft}
                            onRuleChange={inserter_rule.setRule}
                            onTabChange={setInserterTab}
                        />
                    )}
                    {draft && entity_type === 'drill' && (
                        <Box sx={{ p: 2 }}><DrillEditSection
                            drill={draft as DrillFormData}
                            build={drill_target_build}
                            getRecipeInfo={getRecipeInfo}
                            mined_item_names={mined_item_names}
                            output_transfer={entity && JSON.stringify((draft as DrillFormData).target) === JSON.stringify((entity as DrillFormData).target)
                                && sameItem((draft as DrillFormData).mined_item_name, (entity as DrillFormData).mined_item_name)
                                ? output_transfers?.find(transfer => transfer.source.type === 'drill' && transfer.source.id === entity_id) ?? null : null}
                            output_transfer_loading={output_transfers_loading}
                            onEditInserter={id => closeOrConfirm(() => editOutputInserter(id))}
                            onUpdate={updateDrillDraft}
                        /></Box>
                    )}
                    {save_problem && <Alert role="alert" severity="warning" sx={{ mx: 2 }} data-geometry-save-problem>{save_problem}</Alert>}
                    {entity && (
                        <DraftFooter dirty={dirty} onCancel={requestClose} onSave={saveDraft}>
                            {entity_type === 'inserter' && reveal_problems > 0 && inserter_rule.rule.problems.length > 0 && (
                                <Typography variant="body2" color="error" sx={{ mr: 1 }} data-rule-blocked="">
                                    {blockedSummaryOf(inserter_rule.rule.problems)}
                                </Typography>
                            )}
                        </DraftFooter>
                    )}
                    {!entity && (
                        <Typography color="textSecondary" variant="body2">Entity not found.</Typography>
                    )}
                </DialogContent>
            </EditingDialog>
            <DiscardChangesDialog
                open={confirm_open}
                title={`Discard changes to ${title}?`}
                onKeepEditing={() => { setRoute(null); setConfirmOpen(false); }}
                onDiscard={() => {
                    // Restore the nested prompt into the still-open editor before its own trap returns to the node.
                    flushSync(() => setConfirmOpen(false));
                    onClose();
                }}
            />
        </ConfigurationStateContext>
    );
}
