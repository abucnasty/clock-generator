import { StaleCopyDialog, type useClockCopy } from '@/features/results';
import { BuildLibraryDialogs, useConfigurationState, useConfigurationActions, type BuildLibraryControls } from '@/features/configuration';
import { useEffect, type ReactNode, type Dispatch, type SetStateAction } from 'react';
import { Box, Button, Dialog, IconButton, Link, ThemeProvider, Typography } from '@mui/material';
import FullscreenExit from '@mui/icons-material/FullscreenExit';
import LocalCafe from '@mui/icons-material/LocalCafe';
import type { Config } from 'clock-generator/browser';
import { useInserterValidation } from '@/hooks/useInserterValidation';
import { useResolvedColorScheme } from '@/hooks/useResolvedColorScheme';
import { DisplayPreferencesProvider } from '@/hooks/useDisplayPreferences';
import { GameNamesContext, ItemStackSizesContext, NoQualityRecipesContext, SearchOnlyRecipesContext } from '@/hooks/useGameNames';
import { CraftingMachinesContext } from '@/hooks/useCraftingMachines';
import { RuleTimingContext } from '@/components/RuleTimingContext';
import { createAppTheme } from '@/theme/theme';
import type { GameNames } from '@/utils/gameNames';
import type { CraftingMachineData, LiveCoverage } from '@/worker/types';
import type { RuleTiming } from '@/utils/ruleTiming';
import { ChangelogDialog } from '@/components/ChangelogDialog';
import { TermsPopover } from '@/components/TermsPopover';
import { MessageHost, MessageSlot } from '@/components/Messages';
import { BuildValidationPanel } from '@/features/generation';
import { ConfigFlowDiagram } from '@/components/ConfigFlowDiagram';
import { ManualBlueprintDialog } from '@/components/ManualBlueprintDialog';
import { ResearchProfilesDialog } from '@/components/ResearchProfilesDialog';

function DisplayThemeProvider({ children }: { children: ReactNode }) {
    const mode = useResolvedColorScheme();
    return <ThemeProvider theme={createAppTheme(mode)}>{children}</ThemeProvider>;
}

const NO_STACK_SIZES: Readonly<Record<string, number>> = {};

/** The theme, the in-game names every picker and label reads, and the timing the rule editor checks a rule against */
export function PageProviders({ game_names, search_only_recipes, no_quality_recipes, crafting_machines, item_stack_sizes = NO_STACK_SIZES, rule_timing, children }: { game_names: GameNames; search_only_recipes: string[]; no_quality_recipes: string[]; crafting_machines: CraftingMachineData; item_stack_sizes?: Readonly<Record<string, number>>; rule_timing: RuleTiming; children: ReactNode }) {
    return (
        <DisplayPreferencesProvider>
            <DisplayThemeProvider>
                <GameNamesContext value={game_names}>
                    <SearchOnlyRecipesContext value={search_only_recipes}>
                        <NoQualityRecipesContext value={no_quality_recipes}>
                            <ItemStackSizesContext value={item_stack_sizes}>
                                <CraftingMachinesContext value={crafting_machines}>
                                    <RuleTimingContext value={rule_timing}>{children}</RuleTimingContext>
                                </CraftingMachinesContext>
                            </ItemStackSizesContext>
                        </NoQualityRecipesContext>
                    </SearchOnlyRecipesContext>
                </GameNamesContext>
            </DisplayThemeProvider>
        </DisplayPreferencesProvider>
    );
}


/** The Build check starts a new coverage query when Apply changes the output section. */
export function LiveBuildCoverage({ config, ready, attempt, limit_ms, wait_again = 0, onCoverage }: {
    config: Config;
    ready: boolean;
    attempt: number;
    limit_ms?: number;
    wait_again?: number;
    onCoverage: (coverage: LiveCoverage | null, settled: boolean, failed: boolean, late: boolean, error: unknown) => void;
}) {
    const { coverage, settled, failed, late, error } = useInserterValidation(config, ready, attempt, limit_ms, wait_again);
    useEffect(() => onCoverage(coverage, settled, failed, late, error), [coverage, settled, failed, late, error, onCoverage]);
    return null;
}

export function AppFooter({ onOpenChangelog }: { onOpenChangelog: () => void }) {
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
        <Button variant="outlined" size="small" color="inherit" onClick={onOpenChangelog} title="View changelog">
            v{APP_VERSION} · Changelog
        </Button>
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

export function AppValidationPanel({ focus_targets }: { focus_targets?: boolean }) {
    const { fixUnavailable, validation_issues, config, output_transfers, conversion_recovery,
        conversion_pending, target_counts } = useConfigurationState();
    const { handleInserterFix, undoable, goToTarget, editOutputInserter, handleConvertRepeatedUnit } = useConfigurationActions();
    return (
        <BuildValidationPanel issues={validation_issues} machines={config.machines} belts={config.belts} chests={config.chests} inserters={config.inserters} output_transfers={output_transfers}
            onApplyFix={handleInserterFix} fixUnavailable={fixUnavailable} onSwitchType={undoable.switchChestType} onEnableRemoval={undoable.enableChestRemoval}
            onReview={goToTarget} onReviewInserter={editOutputInserter} recovery={conversion_recovery} conversion_pending={conversion_pending} onConvert={handleConvertRepeatedUnit} counts={target_counts} focus_targets={focus_targets} />
    );
}

type DialogState<T = boolean> = [T, Dispatch<SetStateAction<T>>];

interface DiagramDialogProps { open: boolean; onClose: () => void; onEnter: () => void; onExited: () => void }

interface AppDialogsProps {
    clock_copy: ReturnType<typeof useClockCopy>;
    builds: BuildLibraryControls;
    stale_changes: string[];
    terms: DialogState<HTMLElement | null>;
    changelog: DialogState;
    research: DialogState;
    onActiveProfileNumbersChange?: () => void;
    onStartingResearchChange?: () => void;
    diagram: DiagramDialogProps;
}

export function AppDialogs({ builds, clock_copy, stale_changes, diagram,
    terms: [terms_anchor, setTermsAnchor], changelog: [changelog_open, setChangelogOpen],
    research: [research_profiles_open, setResearchProfilesOpen], onActiveProfileNumbersChange, onStartingResearchChange }: AppDialogsProps) {
    const { manual_copy, setManualCopy } = clock_copy;
    const { build_entry_ref, entity_selection, recipe_names, config, layout, layout_editor_ref } = useConfigurationState();
    const active_profile = layout?.build.research.profile ?? config.research?.profile ?? null;
    const { selectEntity } = useConfigurationActions();
    return (
        <>
    <ChangelogDialog open={changelog_open} onClose={() => setChangelogOpen(false)} />
    <BuildLibraryDialogs {...builds.dialogs} onPasteRefused={() => build_entry_ref.current?.pasteFromFactorio()} />
    <TermsPopover anchor_el={terms_anchor} onClose={() => setTermsAnchor(null)} />

    {/* Fullscreen diagram dialog */}
    <Dialog
        fullScreen
        aria-labelledby="diagram-fullscreen-title"
        open={diagram.open}
        onClose={diagram.onClose}
        slotProps={{
            paper: { sx: { bgcolor: 'background.default' } },
            transition: { onEnter: diagram.onEnter, onExited: diagram.onExited },
        }}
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
                <MessageSlot active={diagram.open} in_bar />
                <IconButton onClick={diagram.onClose} size="small" aria-label="Exit fullscreen">
                    <FullscreenExit />
                </IconButton>
            </Box>
            {layout === null && <Box sx={{ px: 2, pt: 1, flexShrink: 0 }}>
                <AppValidationPanel focus_targets={false} />
            </Box>}
            <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                <ConfigFlowDiagram
                    selection={entity_selection}
                    read_only={layout !== null}
                    onSelectionChange={selection => {
                        selectEntity(selection);
                        layout_editor_ref.current?.select(selection);
                    }}
                    height="100%"
                />
            </Box>
        </Box>
    </Dialog>

    <StaleCopyDialog clock_copy={clock_copy} changes={stale_changes} />

    {manual_copy && <ManualBlueprintDialog failure={manual_copy} onClose={() => setManualCopy(null)} />}

    <ResearchProfilesDialog open={research_profiles_open} onClose={() => setResearchProfilesOpen(false)} recipe_options={recipe_names}
        active_profile={active_profile} onActiveProfileNumbersChange={onActiveProfileNumbersChange} onStartingResearchChange={onStartingResearchChange} />

    <MessageHost />
        </>
    );
}
