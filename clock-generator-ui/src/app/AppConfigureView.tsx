import { Alert, Box } from '@mui/material';
import { useConfigurationActions, useConfigurationState } from '@/features/configuration';
import { OverridesForm } from '@/components/OverridesForm';
import { IntroCard } from '@/components/IntroCard';
import { CheckErrorAlert, CheckPlanSection } from '@/features/generation';
import { advancedSetCount } from '@/utils/advancedSummary';
import { canUseCommand, LayoutEditor, useIsNarrow } from '@/features/layout-editor';
import { page_local } from '@/hooks/browserStorage';
import { LayoutResearch } from './LayoutResearch';

/** The Advanced settings of the build, with Check only and what it found */
function AdvancedSection() {
    const { config, target_counts, validation, check_status, busy, note, advanced_open } = useConfigurationState();
    const { updateOverrides, setAdvancedOpen, handleCheckOnly } = useConfigurationActions();
    return <Box data-build-anchor="advanced" sx={{ mt: 0.75, scrollMarginTop: 64 }}>
        <OverridesForm
            imported_checks={config.overrides}
            terminal_swing_count={config.overrides?.terminal_swing_count}
            counts={target_counts}
            search_for_fewer_wake_ups={config.overrides?.search_for_fewer_wake_ups}
            judged_start={config.overrides?.judged_start}
            onUpdate={updateOverrides}
            expanded={advanced_open}
            onExpandedChange={setAdvancedOpen}
            set_count={advancedSetCount(config.overrides)}
            plan_slot={<CheckPlanSection validation={validation} check_status={check_status} busy={busy} onCheckOnly={handleCheckOnly} note={note} in_layout />}
        />
    </Box>;
}

export function AppConfigureView() {
    const {
        view, load_notice, config, engine_config, error, validation, check_status, intro_visible,
        build_entry_ref, library, config_view, layout, layout_editor_ref, replaced_count,
    } = useConfigurationState();
    const { dismissLoadNotice, handleBuildByHand, dismissIntro } = useConfigurationActions();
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
            {error && (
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

            {layout !== null && (
                <LayoutEditor key={`${library.current_id}:${replaced_count}`} ref={layout_editor_ref} layout={layout} view={config_view} active={view === 'configure'}
                    research={<LayoutResearch research={layout.build.research} onChange={layout.setResearch} />} advanced={<AdvancedSection />} storage={page_local} />
            )}
        </Box>
    );
}
