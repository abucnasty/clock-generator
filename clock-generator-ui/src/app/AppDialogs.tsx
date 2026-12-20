import { useEffect, type ComponentProps, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react';
import { Box, Button, Dialog, IconButton, Link, ThemeProvider, Typography } from '@mui/material';
import { FullscreenExit, LocalCafe } from '@mui/icons-material';
import type { ChestType, Config, InserterCoverageIssue, InserterFixOption } from 'clock-generator/browser';
import type { ItemRef } from 'clock-generator/light';
import { useInserterValidation } from '@/hooks/useInserterValidation';
import { useResolvedColorScheme } from '@/hooks/useResolvedColorScheme';
import { DisplayPreferencesProvider } from '@/hooks/useDisplayPreferences';
import { GameNamesContext, NoQualityRecipesContext, SearchOnlyRecipesContext } from '@/hooks/useGameNames';
import { CraftingMachinesContext } from '@/hooks/useCraftingMachines';
import { RuleTimingContext } from '@/components/RuleTimingContext';
import { createAppTheme } from '@/theme/theme';
import type { GameNames } from '@/utils/gameNames';
import type { CraftingMachineData, LiveCoverage, RepeatedUnitsRecovery } from '@/worker/types';
import type { RuleTiming } from '@/utils/ruleTiming';
import type { ConfigFormData } from '@/utils/configForm/formData';
import type { BuildLibrary } from '@/hooks/usePersistedConfigForm';
import type { BlueprintCopyFailure } from '@/hooks/useCopyBlueprint';
import type { BuildEntryHandle } from '@/components/ConfigImportExport';
import { ChangelogDialog } from '@/components/ChangelogDialog';
import { RenameBuildDialog } from '@/components/RenameBuildDialog';
import { OpenSharedBuildDialog } from '@/components/OpenSharedBuildDialog';
import { RefusedConfigDialog } from '@/components/RefusedConfigDialog';
import { TermsPopover } from '@/components/TermsPopover';
import { MessageHost, MessageSlot } from '@/components/Messages';
import { BuildValidationPanel } from '@/components/BuildValidationPanel';
import { ConfigFlowDiagram } from '@/components/ConfigFlowDiagram';
import { StaleCopyDialog } from '@/components/StaleCopyDialog';
import { ManualBlueprintDialog } from '@/components/ManualBlueprintDialog';
import { ResearchProfilesDialog } from '@/components/ResearchProfilesDialog';
import type { buildValidationIssues } from '@/utils/buildValidation';
import type { useOutputTransfers } from '@/hooks/useOutputTransfers';
import type { FocusTarget } from '@/utils/firstProblem';
import type { TargetCounts } from '@/utils/targetCounts';
import { sharedBuildSummary, sharedPlaceNote, type SharedBuild } from '@/utils/shareLink';
import type { useSharedBuildLink } from '@/hooks/useSharedBuildLink';
import type { GeneratedFor } from '@/utils/resultsStaleness';

function DisplayThemeProvider({ children }: { children: ReactNode }) {
    const mode = useResolvedColorScheme();
    return <ThemeProvider theme={createAppTheme(mode)}>{children}</ThemeProvider>;
}

/** The theme, the in-game names every picker and label reads, and the timing the rule editor checks a rule against */
export function PageProviders({ game_names, search_only_recipes, no_quality_recipes, crafting_machines, rule_timing, children }: { game_names: GameNames; search_only_recipes: string[]; no_quality_recipes: string[]; crafting_machines: CraftingMachineData; rule_timing: RuleTiming; children: ReactNode }) {
    return (
        <DisplayPreferencesProvider>
            <DisplayThemeProvider>
                <GameNamesContext value={game_names}>
                    <SearchOnlyRecipesContext value={search_only_recipes}>
                        <NoQualityRecipesContext value={no_quality_recipes}>
                            <CraftingMachinesContext value={crafting_machines}>
                                <RuleTimingContext value={rule_timing}>{children}</RuleTimingContext>
                            </CraftingMachinesContext>
                        </NoQualityRecipesContext>
                    </SearchOnlyRecipesContext>
                </GameNamesContext>
            </DisplayThemeProvider>
        </DisplayPreferencesProvider>
    );
}


/** The Build check starts a new coverage query when Apply changes the output section. */
export function LiveBuildCoverage({ config, ready, onCoverage }: {
    config: Config;
    ready: boolean;
    onCoverage: (coverage: LiveCoverage | null) => void;
}) {
    const coverage = useInserterValidation(config, ready);
    useEffect(() => onCoverage(coverage), [coverage, onCoverage]);
    return null;
}

export function AppFooter({ onOpenChangelog }: { onOpenChangelog: () => void }) {
    const setChangelogOpen = (open: boolean) => { if (open) onOpenChangelog(); };
    return (
    <Box
        component="footer"
        sx={{
            position: 'sticky', bottom: 0, zIndex: theme => theme.zIndex.appBar - 1,
            minHeight: 'var(--footer-height)', flexShrink: 0, px: 1, display: 'flex', flexWrap: 'wrap',
            justifyContent: 'center', alignItems: 'center', columnGap: 2,
            bgcolor: 'var(--studio-bar)', color: 'var(--studio-label)', borderTop: '1px solid var(--studio-frame)',
            '& .MuiButton-root': { textTransform: 'none', py: 0, px: 1, minHeight: 24, fontSize: 12.5, borderColor: 'var(--studio-control)' },
        }}
    >
        <Button variant="outlined" size="small" color="inherit" onClick={() => setChangelogOpen(true)} title="View changelog"
            sx={{ color: 'var(--studio-pulse)' }}>v{APP_VERSION} · Changelog</Button>
        <Typography sx={{ fontSize: 13 }}>
            Created by <Link href="https://www.youtube.com/@abucnasty" target="_blank" rel="noopener noreferrer"
                color="inherit" underline="always">abucnasty</Link>
        </Typography>
        <Button
            href="https://ko-fi.com/J6D4284EZ5"
            target="_blank"
            rel="noopener noreferrer"
            variant="outlined"
            color="inherit"
            size="small"
            startIcon={<LocalCafe />}
            title="Support me on ko-fi.com"
            sx={{ textTransform: 'none', borderRadius: 1 }}
        >
            Support me on Ko-fi
        </Button>
    </Box>
    );
}

interface AppDialogsProps {
    changelog_open: boolean;
    setChangelogOpen: Dispatch<SetStateAction<boolean>>;
    renaming: { key: number; open: boolean };
    library: BuildLibrary;
    automatic_name: string;
    handleRenameSave: (text: string) => void;
    closeRename: () => void;
    focusSwitcher: () => void;
    shared: ReturnType<typeof useSharedBuildLink>;
    shared_shown: SharedBuild | null;
    sharedTitle: (build: SharedBuild) => string;
    itemLabel: (id: string | ItemRef) => string;
    shared_replaces_blank: boolean;
    current_title: string;
    handleOpenShared: () => void;
    build_entry_ref: RefObject<BuildEntryHandle | null>;
    terms_anchor: HTMLElement | null;
    setTermsAnchor: Dispatch<SetStateAction<HTMLElement | null>>;
    diagram_fullscreen: boolean;
    setDiagramFullscreen: Dispatch<SetStateAction<boolean>>;
    onDiagramEnter: () => void;
    onDiagramExited: () => void;
    validation_issues: ReturnType<typeof buildValidationIssues>;
    config: ConfigFormData;
    output_transfers: ReturnType<typeof useOutputTransfers>['transfers'];
    handleInserterFix: (issue: InserterCoverageIssue, fix: InserterFixOption) => void;
    fixUnavailable: (fix: InserterFixOption, issue?: InserterCoverageIssue) => string | null;
    undoable: {
        switchChestType: (index: number, type: ChestType, disposal?: boolean) => void;
        enableChestRemoval: (index: number) => void;
    };
    goToTarget: (target: FocusTarget) => void;
    editOutputInserter: (id: number) => void;
    conversion_recovery: RepeatedUnitsRecovery | undefined;
    conversion_pending: boolean;
    handleConvertRepeatedUnit: () => void;
    target_counts: TargetCounts;
    flow_diagram_props: Omit<ComponentProps<typeof ConfigFlowDiagram>, 'height' | 'onRequestFullscreen'>;
    stale_for: GeneratedFor | null;
    stale_copy: { confirming_stale: boolean; cancel: () => void; confirm: () => void };
    stale_changes: string[];
    manual_copy: BlueprintCopyFailure | null;
    setManualCopy: Dispatch<SetStateAction<BlueprintCopyFailure | null>>;
    research_profiles_open: boolean;
    setResearchProfilesOpen: Dispatch<SetStateAction<boolean>>;
    recipe_names: string[];
}

export function AppDialogs(props: AppDialogsProps) {
    const {
        changelog_open, setChangelogOpen, renaming, library, automatic_name, handleRenameSave,
        closeRename, focusSwitcher, shared, shared_shown, sharedTitle, itemLabel,
        shared_replaces_blank, current_title, handleOpenShared, build_entry_ref, terms_anchor,
        setTermsAnchor, diagram_fullscreen, setDiagramFullscreen, onDiagramEnter,
        onDiagramExited, validation_issues, config, output_transfers,
        handleInserterFix, fixUnavailable, undoable, goToTarget, editOutputInserter,
        conversion_recovery, conversion_pending, handleConvertRepeatedUnit, target_counts,
        flow_diagram_props, stale_for, stale_copy, stale_changes, manual_copy, setManualCopy,
        research_profiles_open, setResearchProfilesOpen, recipe_names,
    } = props;
    return (
        <>
    <ChangelogDialog open={changelog_open} onClose={() => setChangelogOpen(false)} />
    <RenameBuildDialog
        key={renaming.key}
        open={renaming.open}
        initial_name={library.current_meta.name ?? automatic_name}
        onSave={handleRenameSave}
        onClose={closeRename}
        onExited={focusSwitcher}
    />
    <OpenSharedBuildDialog
        open={shared.pending !== null}
        title={shared_shown ? sharedTitle(shared_shown) : ''}
        summary={shared_shown ? sharedBuildSummary(shared_shown.config, itemLabel, { withItem: shared_shown.name !== null }) : ''}
        place_note={sharedPlaceNote(shared_replaces_blank, current_title)}
        onOpen={handleOpenShared}
        onCancel={shared.cancel}
        onExited={focusSwitcher}
    />
    <RefusedConfigDialog kind={shared.refused} onPaste={() => build_entry_ref.current?.pasteFromFactorio()} onClose={shared.closeRefused} />
    <TermsPopover anchor_el={terms_anchor} onClose={() => setTermsAnchor(null)} />

    {/* Fullscreen diagram dialog */}
    <Dialog
        fullScreen
        aria-labelledby="diagram-fullscreen-title"
        open={diagram_fullscreen}
        onClose={() => setDiagramFullscreen(false)}
        slotProps={{ transition: {
            onEnter: onDiagramEnter,
            onExited: onDiagramExited,
        } }}
        PaperProps={{ sx: { bgcolor: 'background.default' } }}
        // a view of the build, not an edit of one entity: Ctrl/Cmd+Z undoes in it as on the page
        data-fullscreen-diagram=""
    >
        <Box sx={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
            <Box
                sx={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    columnGap: 1,
                    alignItems: 'center',
                    px: 2,
                    py: 1,
                    flexShrink: 0,
                    bgcolor: 'background.paper',
                    borderBottom: 1,
                    borderColor: 'divider',
                }}
            >
                <Typography id="diagram-fullscreen-title" variant="h6" component="h2" sx={{ flex: 1 }}>Flow Diagram</Typography>
                {/* the page's header is behind this dialog, so its message shows here */}
                <MessageSlot active={diagram_fullscreen} in_bar />
                <IconButton onClick={() => setDiagramFullscreen(false)} size="small" aria-label="Exit fullscreen">
                    <FullscreenExit />
                </IconButton>
            </Box>
            <Box sx={{ px: 2, pt: 1, flexShrink: 0 }}>
                <BuildValidationPanel issues={validation_issues} machines={config.machines} belts={config.belts} chests={config.chests} inserters={config.inserters} output_transfers={output_transfers}
                    onApplyFix={handleInserterFix} fixUnavailable={fixUnavailable} onSwitchType={undoable.switchChestType} onEnableRemoval={undoable.enableChestRemoval}
                    onReview={target => { setDiagramFullscreen(false); goToTarget(target); }} onReviewInserter={editOutputInserter} recovery={conversion_recovery} conversion_pending={conversion_pending} onConvert={handleConvertRepeatedUnit} counts={target_counts} focus_targets={false} />
            </Box>
            <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                <ConfigFlowDiagram
                    {...flow_diagram_props}
                    height="100%"
                />
            </Box>
        </Box>
    </Dialog>

    {stale_for && (
        <StaleCopyDialog
            open={stale_copy.confirming_stale}
            generated_for={stale_for}
            changes={stale_changes}
            onCancel={stale_copy.cancel}
            onConfirm={stale_copy.confirm}
        />
    )}

    {manual_copy && <ManualBlueprintDialog failure={manual_copy} onClose={() => setManualCopy(null)} />}

    <ResearchProfilesDialog open={research_profiles_open} onClose={() => setResearchProfilesOpen(false)} recipe_options={recipe_names} />

    <MessageHost />
        </>
    );
}
