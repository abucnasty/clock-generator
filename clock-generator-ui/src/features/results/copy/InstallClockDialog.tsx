import Check from '@mui/icons-material/Check';
import ContentCopy from '@mui/icons-material/ContentCopy';
import { Alert, Box, Button, Tab, Tabs, Tooltip, Typography } from '@mui/material';
import { useId, useLayoutEffect, useMemo, useState } from 'react';
import { timingEntitiesOf } from '@/worker/timingMetadata';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { wakeUpsText } from '@/utils/clockSummary';
import { fullClockName } from '@/utils/strategyNames';
import { INSTALL_COPY, needsNoClock, wiringMoves } from '@/utils/installSteps';
import { cardWarningOf } from '@/utils/rateWarning';
import type { GeneratedFor } from '@/utils/resultsStaleness';
import { tabProps } from '@/utils/tabIds';
import { AppDialog } from '@/controls/AppDialog';
import { Disclosure } from '@/controls/Disclosure';
import { BlueprintOutput } from './BlueprintOutput';
import { InstallSteps, WiringList, type WiringPictures } from './InstallSteps';
import { TabBody } from '@/components/TabBody';
import { outputSwingDetail, outputSwingText } from '@/utils/swingCounts';
import type { FoundOrbit } from 'clock-generator/browser';
import { layoutOf, type LayoutLists } from '@/utils/layoutOf';
import type { BuildPicture } from '@/utils/layoutBuildPicture';
import { regionTintsOf } from '@/utils/layoutRegions';
import { tileSizeOf } from '@/utils/layoutSizes';

/** On-demand help shared by the toolbar and fullscreen workspace. Closing keeps the last reference tab. */
export function InstallClockDialog({ open, onClose, selected, blueprint_string, stale_for, copy_label, copied, onCopy, build = null, build_picture = null, orbits = null }: {
    open: boolean;
    onClose: () => void;
    selected: ClockAlternativeView;
    blueprint_string: string | null;
    stale_for: GeneratedFor | null;
    copy_label: string;
    copied: boolean;
    onCopy: () => void;
    /** The build the clock is for, to draw each group's diagram in the wiring reference */
    build?: LayoutLists | null;
    /** The picture of a build that is edited on its layout, which the diagrams then show */
    build_picture?: BuildPicture | null;
    /** What the engine found of the copied regions of the build: null while it loads, where there is none and where it could not tell */
    orbits?: FoundOrbit[] | null;
}) {
    const id = useId();
    const [tab, setTab] = useState<'guide' | 'wiring'>('guide');
    const [modal_root, setModalRoot] = useState<HTMLDivElement | null>(null);
    useLayoutEffect(() => {
        if (!open || !modal_root) return;
        // The persistent workspace Modal keeps its own aria-hidden state. Make the page (including
        // that workspace) inert while this portal is on top, then restore its fullscreen state.
        const background = Array.from(modal_root.parentElement?.children ?? [])
            .filter((element): element is HTMLElement => element !== modal_root && element instanceof HTMLElement)
            .map(element => ({ element, inert: element.inert }));
        for (const { element } of background) element.inert = true;
        return () => { for (const { element, inert } of background) element.inert = inert; };
    }, [open, modal_root]);
    const movesOf = useMemo(() => wiringMoves(open ? timingEntitiesOf(selected) : []), [open, selected]);
    const warning = cardWarningOf(selected);
    const swings = outputSwingText(selected);
    // the pictures of the rows are of the build as it is, which is the build of the clock while the clock is not stale
    const pictures = useMemo((): WiringPictures | undefined => open && build !== null && stale_for === null ? { layout: layoutOf(build, tileSizeOf), regions: regionTintsOf(orbits), build_picture } : undefined,
        [open, build, build_picture, stale_for, orbits]);
    return <AppDialog ref={setModalRoot} open={open} onClose={onClose} max_width="md" dividers title="Install in Factorio" cancel="Close"
        actions={blueprint_string && <Button variant="contained" color={stale_for || warning ? 'warning' : 'secondary'} onClick={onCopy} startIcon={copied ? <Check /> : <ContentCopy />}>
            {copied ? 'Copied' : copy_label}
        </Button>}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {swings && <><Tooltip title={outputSwingDetail(selected)} describeChild><span tabIndex={0}>{swings}</span></Tooltip> · </>}
            {wakeUpsText(selected).value.replace(' a minute', ' wakeups/min')}
        </Typography>
        <Typography variant="caption" color="textSecondary" component="p">{fullClockName(selected)}</Typography>
        {warning && <Alert severity="warning" sx={{ mt: 1 }}>{warning}</Alert>}
        <Tabs value={tab} onChange={(_, value: 'guide' | 'wiring') => setTab(value)} aria-label="Installation help" sx={{ mt: 1, borderBottom: 1, borderColor: 'divider' }}>
            <Tab label="Guide" value="guide" {...tabProps(id, 'guide')} />
            <Tab label="Wiring reference" value="wiring" {...tabProps(id, 'wiring')} />
        </Tabs>
        <TabBody prefix={id} tab="guide" shown={tab === 'guide'}>
            <InstallSteps install={selected.install} stale={stale_for !== null} onShowWiring={() => setTab('wiring')} />
        </TabBody>
        <TabBody prefix={id} tab="wiring" shown={tab === 'wiring'}>
            {stale_for ? <Typography variant="body2">{INSTALL_COPY.stale}</Typography>
                : needsNoClock(selected.install) ? <Typography variant="body2">{INSTALL_COPY.none.detail}</Typography>
                : <WiringList install={selected.install} movesOf={movesOf} pictures={pictures} />}
        </TabBody>
        <Disclosure summary="Advanced · Blueprint string" sx={{ mt: 2 }}>
            <Box sx={{ mt: 1 }}><BlueprintOutput blueprint_string={blueprint_string} stale_for={stale_for} copied={copied} onCopy={onCopy} /></Box>
        </Disclosure>
    </AppDialog>;
}
