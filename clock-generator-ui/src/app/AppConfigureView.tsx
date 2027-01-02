import { useState } from 'react';
import { Alert, Box, Paper, Typography } from '@mui/material';
import { BuildResearchLine } from '@/components/BuildResearchLine';
import { SetpointForm, MachinesForm, InsertersForm, BeltsForm, ChestsForm, DrillsForm, useConfigurationActions, useConfigurationState } from '@/features/configuration';
import { OverridesForm } from '@/components/OverridesForm';
import { IntroCard } from '@/components/IntroCard';
import { CheckErrorAlert, CheckPlanSection } from '@/features/generation';
import { ConfigFlowDiagram } from '@/components/ConfigFlowDiagram';
import { BuildPanel } from '@/components/BuildPanel';
import { LayoutView } from '@/components/LayoutView';
import { advancedSetCount } from '@/utils/advancedSummary';
import { PickupGeometrySummary } from '@/components/PickupGeometrySummary';
import { canUseCommand, LayoutEditor, useIsNarrow } from '@/features/layout-editor';
import { page_local } from '@/hooks/browserStorage';
import { AppValidationPanel } from './AppDialogs';
import { LayoutResearch } from './LayoutResearch';

/** The Advanced settings of the build, with Check only and what it found */
function AdvancedSection() {
    const { config, target_counts, validation, check_status, busy, note, show_advanced, advanced_open, section, layout } = useConfigurationState();
    const { updateOverrides, setAdvancedOpen, handleCheckOnly } = useConfigurationActions();
    return <Box data-build-anchor="advanced" hidden={layout === null && !show_advanced} sx={{ mt: 0.75, scrollMarginTop: 64 }}>
        <OverridesForm
            imported_checks={config.overrides}
            terminal_swing_count={config.overrides?.terminal_swing_count}
            counts={target_counts}
            search_for_fewer_wake_ups={config.overrides?.search_for_fewer_wake_ups}
            judged_start={config.overrides?.judged_start}
            onUpdate={updateOverrides}
            expanded={advanced_open || section === 'advanced'}
            onExpandedChange={setAdvancedOpen}
            set_count={advancedSetCount(config.overrides)}
            plan_slot={<CheckPlanSection validation={validation} check_status={check_status} busy={busy} onCheckOnly={handleCheckOnly} note={note} in_layout={layout !== null} />}
        />
    </Box>;
}

export function AppConfigureView() {
    const {
        view, load_notice, config, engine_config, error, generation_recovery, validation, check_status, intro_visible,
        build_entry_ref, show_configure_side_layout, library, item_names_composite,
        busy, input_ends,
        config_view, section, drill_configs, blank_build, output_transfers, getRecipeInfo, output_generation_issues,
        output_transfers_loading, recipe_names, lane_facts, refused_inserter_ids, region_orbits, entity_selection,
        layout, layout_editor_ref, layout_install, replaced_count, mined_item_names,
    } = useConfigurationState();
    // the sections' Lists take their edits from the same provider; only the build's rows and facts go to them as props
    const {
        dismissLoadNotice, handleBuildByHand, dismissIntro, reviewPickup, applyResearchProfile,
        setConfigView, chooseSection, openDiagramFullscreen, selectEntity,
    } = useConfigurationActions();
    // the docked layout's zoom buttons sit in its header
    const [layout_zoom_slot, setLayoutZoomSlot] = useState<HTMLDivElement | null>(null);
    const can_place = canUseCommand('add-entity', useIsNarrow());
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
                onBuildByHand={can_place ? handleBuildByHand : undefined}
                onDismiss={dismissIntro}
            />
        )}

        {layout !== null ? (
            <LayoutEditor key={`${library.current_id}:${replaced_count}`} ref={layout_editor_ref} layout={layout} view={config_view} active={view === 'configure'}
                research={<LayoutResearch research={layout.build.research} onChange={layout.setResearch} />} advanced={<AdvancedSection />} storage={page_local} />
        ) : (
        <Box sx={{
            display: show_configure_side_layout ? 'grid' : 'block',
            gridTemplateColumns: show_configure_side_layout ? 'minmax(0, 1fr) clamp(340px, 31vw, 520px)' : undefined,
            gap: show_configure_side_layout ? 1.25 : undefined,
            alignItems: 'start',
        }}>
        <Box sx={{ minWidth: 0 }}>
        <SetpointForm key={library.current_id}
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
            {!(intro_visible && blank_build) && <AppValidationPanel />}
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
                        recipe_names={recipe_names}
                    />
                    </Box>

                    <Box data-section="belts-chests" hidden={section !== 'all' && section !== 'belts-chests'}>
                        <BeltsForm
                            belts={config.belts}
                            inserters={config.inserters}
                            item_names={item_names_composite}
                            lane_facts={lane_facts}
                            copies={config.setpoint.copies}
                            output_belt={config.output_belt}
                        />
                        <ChestsForm chests={config.chests} item_names={item_names_composite} />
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
                    selection={entity_selection}
                    onSelectionChange={selectEntity}
                    install={layout_install}
                />
            ) : (
                <Box sx={{ mb: 3 }}>
                    <ConfigFlowDiagram
                        key={`${library.current_id}:${replaced_count}`}
                        selection={entity_selection}
                        onSelectionChange={selectEntity}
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
            />
            </Box>
        </BuildPanel>

        <AdvancedSection />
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
                    selection={entity_selection}
                    onSelectionChange={selectEntity}
                    install={layout_install}
                    zoom_slot={layout_zoom_slot}
                    height={500}
                />
            </Paper>
        )}
        </Box>
        )}

    </Box>
    );
}
