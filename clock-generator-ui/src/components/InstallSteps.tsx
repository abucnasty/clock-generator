import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { Accordion, AccordionDetails, AccordionSummary, Box, Button, Typography } from '@mui/material';
import { WIRING_DETAILS_OPEN_LIMIT, wiringGroupCount, wiringGroupSummary } from 'clock-generator/light';
import { Fragment, useId, useState } from 'react';
import type { ClockInstallFacts } from '@/worker/installFacts';
import { WIRING_LIST_NAME } from '@/utils/a11yLabels';
import { INSTALL_COPY, installSteps, wiringList, type WiringEnd, type WiringMoves, type WiringRow } from '@/utils/installSteps';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { FactorioIcon } from './FactorioIcon';
import { ItemIcon } from './ItemIcon';
import { GameName } from './GameName';
import { RichText } from './RichText';
import { CombinatorTag } from './CombinatorTag';
import { Disclosure } from './Disclosure';
import { LayoutRowPicture } from './LayoutRowPicture';
import { combinatorColour } from '@/utils/combinatorColours';
import { boundsOf } from '@/utils/layoutBounds';
import { regionColour } from '@/utils/layoutColours';
import type { Layout } from '@/utils/layoutOf';
import type { RegionTints } from '@/utils/layoutRegions';

/** Where the steps being folded away is remembered, so a player who knows them is not shown them again */
const COLLAPSED_KEY = 'clock-generator-install-steps-collapsed';
/** Past this many lines (a combinator for one inserter is one line; one for several, a line more) the wiring list scrolls in its own box */
const WIRING_ROWS_SHOWN = 8;
/** The box's height then: about 8 one-line rows */
const WIRING_BOX_PX = 8 * 30 + 36;

/** The lines of the list: one per inserter or drill, and a line more for a combinator of several, or for the combinator's own line */
const linesOf = (rows: WiringRow[]) => rows.reduce((lines, row) => lines + row.entries.length + (row.line !== undefined || row.entries.length > 1 ? 1 : 0), 0);

/** What the rows of the wiring list draw of the build: its places, and the regions the engine found in it */
export interface WiringPictures {
    layout: Layout;
    /** Null where the answer is null, still loading, or holds no region: no row then shows one */
    regions: RegionTints | null;
}

function readCollapsed(): boolean {
    try {
        return window.localStorage.getItem(COLLAPSED_KEY) === 'true';
    } catch {
        return false;
    }
}

function writeCollapsed(collapsed: boolean) {
    try {
        if (collapsed) {
            window.localStorage.setItem(COLLAPSED_KEY, 'true');
        } else {
            window.localStorage.removeItem(COLLAPSED_KEY);
        }
    } catch {
        // the page works without it: the steps open again next time
    }
}

interface InstallStepsProps {
    install: ClockInstallFacts;
    /** What an inserter or drill moves and between which ends, by entity id ("inserter:3"); empty when unknown */
    movesOf: (id: string) => WiringMoves;
    /** The clocks are for an earlier build: the wiring list would name inserters of a build that has changed */
    stale: boolean;
    /** The Install context already supplies the disclosure, so all steps stay visible. */
    always_open?: boolean;
    /** Open the shared wiring reference instead of repeating it in the guide. */
    onShowWiring?: () => void;
}

/** An arrow between two parts of a route; a screen reader hears a comma */
function Arrow() {
    return (
        <>
            <span aria-hidden="true">→</span>
            <Box component="span" sx={VISUALLY_HIDDEN}>, </Box>
        </>
    );
}

/** "Machine 2" and the icon of its recipe in brackets, "Machine 2 (icon)" */
function WiringEndText({ end }: { end: WiringEnd }) {
    return (
        <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
            <span>{end.label.replace(' ', '\u00a0')}</span>
            {end.recipe !== undefined && (
                <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.25 }}>
                    <span aria-hidden="true">(</span>
                    <FactorioIcon name={end.recipe} recipe size={20} titled fallback={<GameName id={end.recipe} kind="recipe" />} />
                    <span aria-hidden="true">)</span>
                </Box>
            )}
        </Box>
    );
}

/** The tint of the region an inserter is in, with its number; nothing where the engine's answer gives it none (or the place between the regions) */
function RegionSquare({ region }: { region: number | undefined }) {
    if (region === undefined || region < 1) return null;
    return (
        <Box component="span" role="img" aria-label={`Region ${region}`} data-region-square={region}
            sx={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', boxSizing: 'border-box', width: 16, height: 16, ml: 0.5, bgcolor: regionColour(region), color: '#1a1a1a',
                border: '1px solid', borderColor: 'text.primary', borderRadius: '2px', font: '700 10px/1 sans-serif', verticalAlign: 'text-bottom' }}>
            <span aria-hidden="true">{region}</span>
        </Box>
    );
}

/**
 * One inserter or drill, as its combinator's description has it: source, the item it moves, then the sink with the recipe
 * of a machine: "Inserter 1 — Belt 1 → [icon] → Machine 2 ([recipe icon])". A drill is its own source: "Drill 1 → [icon] →
 * Machine 2". A screen reader hears "Inserter 1, Belt 1, Iron plate, Machine 2, Iron gear". A run that does not name the
 * ends keeps the earlier line, "Inserter 1 — [icon]: Belt 1 to Machine 1".
 */
function WiringEntryText({ entry, region }: { entry: WiringRow['entries'][number]; region?: number }) {
    const items = (
        <Box component="span" sx={{ display: 'inline-flex', flexShrink: entry.to ? undefined : 0, gap: 0.5 }}>
            {entry.items.map((item, index) => (
                <Fragment key={index}>
                    {index > 0 && <Box component="span" sx={VISUALLY_HIDDEN}>, </Box>}
                    <ItemIcon item={item} size={20} titled fallback={<GameName id={item} />} />
                </Fragment>
            ))}
        </Box>
    );
    if (entry.to !== undefined) {
        return (
            <Box component="span" data-wiring-moves="" sx={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 0.75, maxWidth: '100%' }}>
                <span>{entry.label}</span>
                <RegionSquare region={region} />
                {entry.from !== undefined ? (
                    <>
                        <span aria-hidden="true">—</span>
                        <Box component="span" sx={VISUALLY_HIDDEN}>, </Box>
                        <WiringEndText end={entry.from} />
                    </>
                ) : null}
                {entry.items.length > 0 && <><Arrow />{items}</>}
                <Arrow />
                <WiringEndText end={entry.to} />
            </Box>
        );
    }
    const moves = entry.items.length > 0 || entry.route !== '';
    return (
        <>
            {entry.label}
            <RegionSquare region={region} />
            {moves && (
                <>
                    <span aria-hidden="true"> — </span>
                    <Box component="span" sx={VISUALLY_HIDDEN}>, </Box>
                    <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', maxWidth: '100%', verticalAlign: 'middle' }}>
                        {items}
                        <Box component="span" sx={{ minWidth: 0 }}>{entry.items.length > 0 && entry.route ? ': ' : ''}{entry.route}</Box>
                    </Box>
                </>
            )}
        </>
    );
}

/**
 * One combinator. Its diagram and summary lead when the build has positions. The details keep the game's description
 * header and every inserter or drill to wire, with an option to fold them away.
 */
function WiringItem({ row, pictures, draw_layout }: { row: WiringRow; pictures?: WiringPictures; draw_layout: boolean }) {
    const regionOf = (index: number) => pictures?.regions?.of.get(`${row.kind}:${row.ids[index]}`);
    const swatch = row.letter !== undefined && <CombinatorTag letter={row.letter} />;
    const letter = row.letter;
    const has_picture = draw_layout && pictures !== undefined && letter !== undefined;
    const starts_open = row.entries.length <= WIRING_DETAILS_OPEN_LIMIT;
    const has_disclosure = has_picture || !starts_open;
    const inline_swatch = !has_disclosure && swatch;
    const not_drawn = has_picture ? pictures.layout.left_out.filter(entity => entity.kind === row.kind && row.ids.includes(entity.id)) : [];
    const single = row.line === undefined && row.entries.length === 1;
    let body;
    if (single) {
        body = (
            <Box component="span" {...(has_disclosure ? { 'data-wiring-entry': '' } : {})}>
                {inline_swatch}{inline_swatch && ' '}
                <WiringEntryText entry={row.entries[0]} region={regionOf(0)} />
            </Box>
        );
    } else {
        body = (
            <>
                {row.line === undefined ? (
                    <>
                        {inline_swatch}{inline_swatch && ' '}
                        <Box component="span" sx={{ fontWeight: 600 }}>{row.combinator}</Box>
                        {row.letter === undefined && <Box component="span" sx={{ color: 'text.secondary' }}> ({INSTALL_COPY.oneCombinator})</Box>}
                    </>
                ) : (
                    <Box component="span" data-wiring-line="">{inline_swatch}{inline_swatch && ' '}<RichText text={row.line} /></Box>
                )}
                {has_disclosure && row.line !== undefined && !starts_open && !row.line.includes(`(${row.ids.join(', ')})`) && (
                    <Box component="div" sx={{ fontWeight: 600 }}>{row.combinator}</Box>
                )}
                <Box component="ul" sx={{ m: 0, pl: 2.5, ...(row.line === undefined ? {} : { color: 'text.secondary' }) }}>
                    {row.entries.map((entry, index) => (
                        <li key={entry.label} data-wiring-entry=""><WiringEntryText entry={entry} region={regionOf(index)} /></li>
                    ))}
                </Box>
            </>
        );
    }
    if (!has_disclosure) {
        return <Box component="li" sx={{ py: 0.5 }} data-wiring-row={row.combinator} {...(single ? { 'data-wiring-entry': '' } : {})}>{body}</Box>;
    }
    const summary = wiringGroupSummary(row.kind, row.entries.length, row.entries.map(entry => ({ from: entry.from?.label, to: entry.to?.label })));
    return (
        <Box component="li" sx={{ listStyle: 'none', py: 1, '& + &': { borderTop: 1, borderColor: 'divider' } }} data-wiring-row={row.combinator}>
            <Typography component="p" variant="body2" sx={{ display: 'flex', alignItems: 'baseline', gap: 0.75, mb: 1, fontWeight: 600 }}>
                {swatch}<span>{swatch && '· '}{summary}</span>
            </Typography>
            {has_picture && (
                <LayoutRowPicture layout={pictures.layout} kind={row.kind} ids={row.ids} colour={combinatorColour(letter)}
                    label={`Where ${row.combinator.charAt(0).toLowerCase()}${row.combinator.slice(1)} ${row.ids.length > 1 ? 'are' : 'is'} in the build`} />
            )}
            <Disclosure summary={`Show the ${wiringGroupCount(row.kind, row.entries.length)}`} open={starts_open} sx={{ mt: 0.5 }}>
                {body}
                {not_drawn.length > 0 && (
                    <Typography variant="caption" component="p" sx={{ m: 0, mt: 0.5 }} data-wiring-not-drawn>
                        Not drawn, no position: {not_drawn.map(entity => `${entity.kind === 'inserter' ? 'Inserter' : 'Drill'} ${entity.id}`).join(', ')}.
                    </Typography>
                )}
            </Disclosure>
        </Box>
    );
}

/** What to wire to each combinator: what each inserter carries and between which ends */
export function WiringList({ install, movesOf, pictures }: Pick<InstallStepsProps, 'install' | 'movesOf'> & { pictures?: WiringPictures }) {
    const caption_id = useId();
    const rows = wiringList(install, movesOf);
    // a row that carries a picture is tall: the list is no box of its own then, and the dialog's body scrolls
    const carries_pictures = pictures !== undefined && boundsOf(pictures.layout) !== null && rows.some(row => row.letter !== undefined);
    const scrolls = !carries_pictures && !rows.some(row => row.entries.length > WIRING_DETAILS_OPEN_LIMIT) && linesOf(rows) > WIRING_ROWS_SHOWN;
    return (
        <Box
            role="region"
            aria-label={WIRING_LIST_NAME}
            // a box that scrolls takes the focus, so that it scrolls from the keyboard
            tabIndex={scrolls ? 0 : undefined}
            sx={{
                mt: 1,
                px: 1.5,
                py: 1,
                maxHeight: scrolls ? WIRING_BOX_PX : undefined,
                overflow: 'auto',
                border: 1,
                borderColor: 'divider',
                bgcolor: 'background.default',
            }}
            data-wiring-list
        >
            <Typography id={caption_id} variant="body2" color="text.secondary" data-wiring-caption>{INSTALL_COPY.wiringCaption}</Typography>
            <Typography
                component="ul"
                role="list"
                variant="body2"
                aria-labelledby={caption_id}
                sx={{ m: 0, mt: 0.5, pl: carries_pictures ? 0 : 2.5, listStylePosition: carries_pictures ? 'inside' : undefined, overflowWrap: 'anywhere' }}
            >
                {rows.map(row => <WiringItem key={row.combinator} row={row} pictures={pictures} draw_layout={carries_pictures} />)}
            </Typography>
        </Box>
    );
}

/**
 * The numbered steps that put the clock into the game, with the list of what to wire to each combinator. Open unless
 * the player folded it away; while the clocks are for an earlier build, only one line.
 */
export function InstallSteps({ install, movesOf, stale, always_open = false, onShowWiring }: InstallStepsProps) {
    const [expanded, setExpanded] = useState(() => !readCollapsed());
    const summary_id = useId();
    const details_id = useId();
    const steps = installSteps(install);

    const content = stale ? (
        <Typography variant="body2" data-install-stale>{INSTALL_COPY.stale}</Typography>
    ) : (
        <Box component="ol" sx={{ m: 0, pl: 3, maxWidth: '80ch' }}>
            {steps.map(step => (
                <Box component="li" key={step.id} sx={{ mb: 1.5 }} data-install-step={step.id}>
                    <Typography variant="body2" component="p" sx={{ fontWeight: 600 }}>{step.title}</Typography>
                    <Typography variant="body2" component="p" color="text.secondary">{step.detail}</Typography>
                    {(step.id === 'wire' || step.id === 'drills') && (onShowWiring
                        ? <Button size="small" color="inherit" onClick={onShowWiring} sx={{ mt: 0.5 }}>View wiring reference</Button>
                        : <WiringList install={install} movesOf={movesOf} />)}
                </Box>
            ))}
        </Box>
    );
    if (always_open) {
        return <Box data-install-steps sx={{ mt: 1 }}>{content}</Box>;
    }
    return (
        <Accordion
            expanded={expanded}
            onChange={(_, open) => {
                setExpanded(open);
                writeCollapsed(!open);
            }}
            disableGutters
            variant="outlined"
            sx={{ mt: 2, bgcolor: 'background.paper' }}
            data-install-steps
            slotProps={{ region: { 'aria-labelledby': summary_id } }}
        >
            <AccordionSummary expandIcon={<ExpandMoreIcon />} id={summary_id} aria-controls={details_id}>
                <Typography component="span" variant="subtitle1" sx={{ fontWeight: 600 }}>{INSTALL_COPY.heading}</Typography>
            </AccordionSummary>
            <AccordionDetails id={details_id} sx={{ pt: 0 }}>
                {content}
            </AccordionDetails>
        </Accordion>
    );
}
