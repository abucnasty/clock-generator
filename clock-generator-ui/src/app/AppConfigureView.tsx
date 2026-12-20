import { useState } from 'react';
import { Alert, Box, Paper, Typography } from '@mui/material';
import { modeledFluidProducts, sameItem } from 'clock-generator/light';
import { FLUIDS } from '@/utils/fluids';
import { SetpointForm } from '@/components/SetpointForm';
import { BuildResearchLine } from '@/components/BuildResearchLine';
import { MachinesForm, InsertersForm, BeltsForm, ChestsForm, DrillsForm, useConfigurationActions, useConfigurationState } from '@/features/configuration';
import { OverridesForm } from '@/components/OverridesForm';
import { IntroCard } from '@/components/IntroCard';
import { BuildValidationPanel } from '@/components/BuildValidationPanel';
import { ConfigFlowDiagram } from '@/components/ConfigFlowDiagram';
import { BuildPanel } from '@/components/BuildPanel';
import { LayoutView } from '@/components/LayoutView';
import { advancedSetCount } from '@/utils/advancedSummary';
import { CheckErrorAlert } from '@/components/CheckErrorAlert';
import { CheckPlanSection } from '@/components/CheckPlanSection';
import { PickupGeometrySummary } from '@/components/PickupGeometrySummary';
import { asksCopyOffset } from '@/utils/copyOffset';
import { hasImportedBeltDrops } from '@/utils/inserterMetadata';

export function AppConfigureView() {
    const {
        view, load_notice, config, engine_config, error, generation_recovery, validation, check_status, intro_visible,
        build_entry_ref, show_configure_side_layout, library, target_counts, machines_max, item_names_composite,
        eligible_outputs, destroyed_item_names, fluid_setpoint, setpoint_reason, checked_coverage, busy, input_ends,
        config_view, section, drill_configs, blank_build, validation_issues, output_transfers, fixUnavailable,
        conversion_recovery, conversion_pending, getRecipeInfo, output_generation_issues, output_transfers_loading,
        recipe_names, lane_facts, refused_inserter_ids, region_orbits, flow_diagram_props, stale_for, selected_clock,
        entity_dialog_props, replaced_count, mined_item_names, show_advanced, advanced_open, note,
    } = useConfigurationState();
    const {
        dismissLoadNotice, handleBuildByHand, dismissIntro, updateSetpoint, reviewPickup, applyResearchProfile,
        setConfigView, chooseSection, handleInserterFix, undoable, goToTarget, editOutputInserter,
        handleConvertRepeatedUnit, fixOutputRoute, addMachine, updateMachine, patchMachine, duplicate, addBelt,
        updateBelt, addChest, updateChest, addInserter, updateInserter, updateInsertersUndoable, openDiagramFullscreen,
        addDrill, updateDrill, updateOverrides, setAdvancedOpen, handleCheckOnly,
    } = useConfigurationActions();
    // the docked layout's zoom buttons sit in its header
    const [layout_zoom_slot, setLayoutZoomSlot] = useState<HTMLDivElement | null>(null);
    return (
    <Box data-build-view="configure" data-build-anchor="configure" sx={{ display: view === 'configure' ? 'block' : 'none' }}>
        {load_notice && (
            <Alert severity="warning" sx={{ mb: 2 }} onClose={dismissLoadNotice}>
                {load_notice}
            </Alert>
        )}
        {config.fluid_topology !== undefined && engine_config.fluid_topology === undefined && (
            <Alert severity="warning" sx={{ mb: 2 }}>
                Dropped the imported fluid connections and storage because the machines changed.
            </Alert>
        )}
        {error && !generation_recovery && (
            <Alert severity="error" sx={{ mb: 2 }}>
                {error}
            </Alert>
        )}
        <CheckErrorAlert message={validation.status === 'invalid' && check_status === 'invalid' && validation.crashed ? validation.message : null} crashed internal={validation.status === 'invalid' ? validation.internal : undefined} />

        {intro_visible && (
            <IntroCard
                onPaste={() => build_entry_ref.current?.pasteFromFactorio()}
                onTryExample={() => build_entry_ref.current?.openExamples()}
                onBuildByHand={handleBuildByHand}
                onDismiss={dismissIntro}
            />
        )}

        <Box sx={{
            display: show_configure_side_layout ? 'grid' : 'block',
            gridTemplateColumns: show_configure_side_layout ? 'minmax(0, 1fr) clamp(340px, 31vw, 520px)' : undefined,
            gap: show_configure_side_layout ? 1.25 : undefined,
            alignItems: 'start',
        }}>
        <Box sx={{ minWidth: 0 }}>
        <SetpointForm key={library.current_id}
            item={config.setpoint.item}
            items_per_second={config.setpoint.items_per_second}
            copies={config.setpoint.copies}
            counts={target_counts}
            machines_max={machines_max}
            item_names={item_names_composite}
            made_items={eligible_outputs}
            used_items={destroyed_item_names}
            fluid={fluid_setpoint}
            reason={setpoint_reason}
            modeled_fluid={modeledFluidProducts(engine_config.fluid_topology).some(fluid => sameItem(fluid, engine_config.setpoint.item))}
            onItemChange={(item) => updateSetpoint('item', item)}
            onItemsPerSecondChange={(value) => updateSetpoint('items_per_second', value)}
            onCountsChange={(counts) => {
                updateSetpoint('counts', counts === 'made' ? undefined : counts);
                // an item destroyed is never a fluid: the field asks for an item again
                if (counts === 'destroyed' && config.setpoint.item !== null && FLUIDS.has(config.setpoint.item.name)) updateSetpoint('item', null);
            }}
            onCopiesChange={(value) => updateSetpoint('copies', value)}
            copy_offset={config.setpoint.copy_offset}
            show_copy_offset={asksCopyOffset(config.setpoint)}
            onCopyOffsetChange={(value) => updateSetpoint('copy_offset', value)}
            copy_offset_note={checked_coverage?.dropRoom}
            research_slot={<>
                <PickupGeometrySummary compact build={config} onEdit={reviewPickup} busy={busy}
                    backed_up={input_ends === null ? null : input_ends.infinite + input_ends.unknown === 0 && input_ends.dead_end > 0} />
                <BuildResearchLine form={config} onApply={applyResearchProfile} compact />
            </>}
        />

        <BuildPanel view={config_view} onViewChange={setConfigView}
            section={section} onSectionChange={chooseSection} docked={show_configure_side_layout}
            counts={{ machines: config.machines.length, storage: config.belts.length + config.chests.length,
                inserters: config.inserters.length, drills: drill_configs.length }}>
            {!(intro_visible && blank_build) && <BuildValidationPanel issues={validation_issues} machines={config.machines} belts={config.belts} chests={config.chests} inserters={config.inserters} output_transfers={output_transfers}
                onApplyFix={handleInserterFix} fixUnavailable={fixUnavailable} onSwitchType={undoable.switchChestType} onEnableRemoval={undoable.enableChestRemoval}
                onReview={goToTarget} onReviewInserter={editOutputInserter} recovery={conversion_recovery} conversion_pending={conversion_pending} onConvert={handleConvertRepeatedUnit} counts={target_counts} />}
            {/* in the order a row's sources are made in: an inserter's machines, belts and chests are above it */}
            {config_view === 'list' ? (
                <>
                    <Box data-section="machines" hidden={section !== 'all' && section !== 'machines'}>
                    <MachinesForm
                        engine_config={engine_config}
                        machines={config.machines}
                        belts={config.belts}
                        chests={config.chests}
                        inserters={config.inserters}
                        drills={drill_configs}
                        getRecipeInfo={getRecipeInfo}
                        output_transfers={output_transfers}
                        output_generation_issues={output_generation_issues}
                        output_transfers_loading={output_transfers_loading}
                        onFixOutput={fixOutputRoute}
                        onEditInserter={editOutputInserter}
                        recipe_names={recipe_names}
                        onAdd={addMachine}
                        onUpdate={updateMachine}
                        onPatch={patchMachine}
                        onRemove={undoable.removeMachine}
                        onReorder={undoable.reorderMachines}
                        onDuplicate={duplicate.machines}
                    />
                    </Box>

                    <Box data-section="belts-chests" hidden={section !== 'all' && section !== 'belts-chests'}>
                        <BeltsForm
                            geometry_belt_ids={config.belts.filter(belt => hasImportedBeltDrops(config.inserters, belt.id)).map(belt => belt.id)}
                            belts={config.belts}
                            item_names={item_names_composite}
                            onAdd={addBelt}
                            onUpdate={updateBelt}
                            onRemove={undoable.removeBelt}
                            onReorder={undoable.reorderBelts}
                            onDuplicate={duplicate.belts}
                            lane_facts={lane_facts}
                            copies={config.setpoint.copies}
                            output_belt={config.output_belt}
                        />
                        <ChestsForm
                            chests={config.chests}
                            item_names={item_names_composite}
                            onAdd={addChest}
                            onUpdate={updateChest}
                            onSwitchType={undoable.switchChestType}
                            onRemove={undoable.removeChest}
                            onReorder={undoable.reorderChests}
                            onDuplicate={duplicate.chests}
                        />
                    </Box>

                    <Box data-section="inserters" hidden={section !== 'all' && section !== 'inserters'}>
                    <InsertersForm
                        key={library.current_id}
                        refused_ids={refused_inserter_ids}
                        inserters={config.inserters}
                        machines={config.machines}
                        belts={config.belts}
                        chests={config.chests}
                        drills={drill_configs}
                        item_names={item_names_composite}
                        getRecipeInfo={getRecipeInfo}
                        onAdd={addInserter}
                        onUpdate={updateInserter}
                        onRemove={undoable.removeInserter}
                        onReorder={undoable.reorderInserters}
                        onDuplicate={duplicate.inserters}
                        onBulkUpdate={updateInsertersUndoable}
                    />
                    </Box>
                </>
            ) : config_view === 'layout' ? (
                <LayoutView
                    machines={config.machines}
                    inserters={config.inserters}
                    belts={config.belts}
                    chests={config.chests}
                    drills={drill_configs}
                    ground_inserters={config._ground_inserters}
                    orbits={region_orbits}
                    selection={flow_diagram_props.selection}
                    onSelectionChange={flow_diagram_props.onSelectionChange}
                    install={stale_for === null ? selected_clock?.install ?? null : null}
                    edit={entity_dialog_props}
                />
            ) : (
                <Box sx={{ mb: 3 }}>
                    <ConfigFlowDiagram
                        key={`${library.current_id}:${replaced_count}`}
                        {...flow_diagram_props}
                        onRequestFullscreen={openDiagramFullscreen}
                    />
                </Box>
            )}

            {/* outside the toggle: the diagram does not show the drills' settings */}
            <Box data-section="drills" hidden={config_view === 'list' && section !== 'all' && section !== 'machines'}>
            <DrillsForm
                drills={drill_configs}
                mined_item_names={mined_item_names}
                machines={config.machines}
                belts={config.belts}
                chests={config.chests}
                inserters={config.inserters}
                getRecipeInfo={getRecipeInfo}
                output_transfers={output_transfers}
                output_transfers_loading={output_transfers_loading}
                onAdd={addDrill}
                onUpdate={updateDrill}
                onRemove={undoable.removeDrill}
                onReorder={undoable.reorderDrills}
                onDuplicate={duplicate.drills}
            />
            </Box>
        </BuildPanel>

        <Box data-build-anchor="advanced" hidden={!show_advanced}
            sx={{ mt: 0.75, scrollMarginTop: 64 }}>
            <OverridesForm
                imported_checks={config.overrides}
                terminal_swing_count={config.overrides?.terminal_swing_count}
                counts={target_counts}
                search_for_fewer_wake_ups={config.overrides?.search_for_fewer_wake_ups}
                judged_start={config.overrides?.judged_start}
                onUpdate={updateOverrides}
                expanded={advanced_open || section === 'advanced'}
                onExpandedChange={open => {
                    setAdvancedOpen(open);
                    if (!open && section === 'advanced') chooseSection('machines');
                }}
                set_count={advancedSetCount(config.overrides)}
                plan_slot={(
                    <CheckPlanSection
                        validation={validation}
                        check_status={check_status}
                        busy={busy}
                        onCheckOnly={handleCheckOnly}
                        note={note}
                    />
                )}
            />
        </Box>
        </Box>

        {show_configure_side_layout && (
            <Paper
                component="aside"
                aria-label="Build layout preview"
                variant="outlined"
                data-configure-layout-dock=""
                sx={{
                    position: 'sticky',
                    top: 'calc(var(--app-header-height, 54px) + 8px)',
                    p: 1.25,
                    borderColor: 'var(--studio-frame)',
                    borderTop: '3px solid var(--studio-pulse)',
                    bgcolor: 'var(--studio-panel)',
                    maxHeight: 'calc(100dvh - var(--app-header-height, 54px) - var(--footer-height) - 20px)',
                    overflowY: 'auto',
                }}
            >
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1 }}>
                    <Typography variant="subtitle2" sx={{ fontWeight: 700, color: 'var(--studio-title)' }}>Build layout</Typography>
                    <Typography variant="caption" color="text.secondary">Click an entity to edit</Typography>
                    <div ref={setLayoutZoomSlot} />
                </Box>
                <LayoutView
                    machines={config.machines}
                    inserters={config.inserters}
                    belts={config.belts}
                    chests={config.chests}
                    drills={drill_configs}
                    ground_inserters={config._ground_inserters}
                    orbits={region_orbits}
                    selection={flow_diagram_props.selection}
                    onSelectionChange={flow_diagram_props.onSelectionChange}
                    install={stale_for === null ? selected_clock?.install ?? null : null}
                    edit={entity_dialog_props}
                    zoom_slot={layout_zoom_slot}
                    height={500}
                />
            </Paper>
        )}
        </Box>

    </Box>
    );
}
