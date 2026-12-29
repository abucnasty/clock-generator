import { UNMAPPED_SIDE_LOAD_ADVICE, UNMAPPED_SIDE_LOAD_WHY, entityLabel, unmappedSideLoadCopies } from 'clock-generator/light';
import type { GroundInserterNote, InserterFormData, MachineFormData } from '@/utils/configForm/formData';
import { alpha, Box, Typography, useTheme } from '@mui/material';
import { useId, type ReactNode } from 'react';
import { useGameNames } from '../hooks/useGameNames';
import { ADVISORY_COPY, advisoryInserters, advisoryLine, advisoryMachines, dropsByTiles, idLines, outputDropFact, pickupFact, pickupNotTestedWhy, sharedDrillSlotsRows, sharedItemSlotsRows, type Advisory } from '../utils/advisory';
import { groundInserterLine } from '../utils/blueprintPaste';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { WithQuality } from '@/controls/QualityBadge';
import { InserterIcon } from './InserterIcon';
import { MachineIcon } from './MachineIcon';
import { InserterChipIcon, NoteChips, NoteLine, NoteFacts as Facts } from './NoteLine';
import { ScrollX } from './ScrollX';

/** The narrowest the drawing gets: its smallest words stay about 11 px high */
const DRAWING_MIN_WIDTH = 420;

/**
 * An advisory of the Build check as one line: its mark, what it is, the inserters or machines it is about (each a step to
 * its row), and Details, which opens a window with the rest.
 */
export function AdvisoryLine({ advisory, severity, inserters, machines, onReviewInserter, onReviewMachine }: {
    advisory: Advisory;
    severity: 'warning' | 'info' | 'error';
    inserters: readonly InserterFormData[];
    machines: readonly MachineFormData[];
    onReviewInserter?: (id: number) => void;
    onReviewMachine?: (id: number) => void;
}) {
    const inserter_ids = advisoryInserters(advisory);
    const machine_ids = advisoryMachines(advisory);
    return <NoteLine mark={severity} mark_label={severity === 'info' ? ADVISORY_COPY.marks.info : ADVISORY_COPY.marks.warning}
        title={advisoryLine(advisory)} details={ADVISORY_COPY.details}
        chips={<>
            {inserter_ids.length > 0 && <NoteChips label={ADVISORY_COPY.chips.inserters} kind="inserter" ids={inserter_ids} onClick={onReviewInserter}
                icon={id => <InserterChipIcon value={inserters.find(row => row.id === id)} />} />}
            {machine_ids.length > 0 && <NoteChips label={ADVISORY_COPY.chips.machines} kind="machine" ids={machine_ids} onClick={onReviewMachine}
                icon={id => <MachineIcon machine={machines.find(row => row.id === id) ?? {}} size={20} />} />}
        </>}>
        <AdvisoryDetail advisory={advisory} inserters={inserters} />
    </NoteLine>;
}

/** The inserters left out at the ground; `line` draws a line's words where the owner links the names in them */
export function GroundInserterList({ inserters, line }: { inserters: readonly GroundInserterNote[]; line?: (row: GroundInserterNote, text: string) => ReactNode }) {
    const { itemLabel } = useGameNames();
    return <Box component="ul" sx={{ my: 0, pl: 2.5 }}>
        {inserters.map(row => <Typography component="li" variant="body2" key={row.entity_number}>
            <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, verticalAlign: 'middle' }}>
                <WithQuality quality={row.quality} size={18}><FactorioIcon name={row.name} size={18} alt="" /></WithQuality>
                {line ? <span>{line(row, groundInserterLine(row, itemLabel))}</span> : groundInserterLine(row, itemLabel)}
            </Box>
        </Typography>)}
    </Box>;
}

/** The window of an advisory: a picture or a list where there is one, then why, what it can cost and what to do where its words say them */
function AdvisoryDetail({ advisory, inserters }: { advisory: Advisory; inserters: readonly InserterFormData[] }) {
    const { itemLabel } = useGameNames();
    switch (advisory.kind) {
        case 'ground-inserters': {
            const words = ADVISORY_COPY.groundInserters;
            const chained = advisory.inserters.some(row => row.chained);
            return <Box sx={{ display: 'grid', gap: 2 }}>
                <GroundInserterList inserters={advisory.inserters} />
                <Facts rows={[
                    [ADVISORY_COPY.labels.why, chained ? words.whyChained : words.whyStandalone],
                    [ADVISORY_COPY.labels.cost, words.cost],
                    [ADVISORY_COPY.labels.fix, chained ? words.fixChained : words.fixStandalone],
                ]} />
            </Box>;
        }
        case 'side-loaded-drop': {
            const words = ADVISORY_COPY.sideLoadedDrop;
            const unmapped = advisory.drops.flatMap(({ inserter_id, unmapped_copies }) =>
                unmapped_copies === undefined ? [] : [{ inserter_id, copies: unmapped_copies }]);
            if (unmapped.length > 0) return <Box sx={{ display: 'grid', gap: 2 }}>
                <Box component="ul" sx={{ my: 0, pl: 2.5 }}>
                    {unmapped.map(drop => <Typography component="li" variant="body2" key={drop.inserter_id}>
                        {entityLabel('inserter', drop.inserter_id)}, {unmappedSideLoadCopies(drop.copies)}
                    </Typography>)}
                </Box>
                <Facts rows={[[ADVISORY_COPY.labels.why, UNMAPPED_SIDE_LOAD_WHY], [ADVISORY_COPY.labels.fix, UNMAPPED_SIDE_LOAD_ADVICE]]} />
            </Box>;
            return <Box sx={{ display: 'grid', gap: 2 }}>
                {dropsByTiles(advisory.drops).map(group => <SideLoadDrawing key={group.tiles} tiles={group.tiles} inserters={group.inserters}
                    kinds={kindsOf(group.inserters.map(id => inserters.find(row => row.id === id)))} />)}
                <Facts rows={[[ADVISORY_COPY.labels.why, words.why], [ADVISORY_COPY.labels.cost, words.cost], [ADVISORY_COPY.labels.fix, words.fix]]} />
            </Box>;
        }
        case 'pickup-not-tested': {
            const words = ADVISORY_COPY.pickupNotTested;
            return <Box sx={{ display: 'grid', gap: 2 }}>
                <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                    {advisory.pickups.map(pickup => <Typography component="li" variant="body2" key={`${pickup.inserter_id}:${pickup.item.name}:${pickup.item.quality}`}>{pickupFact(pickup, itemLabel)}</Typography>)}
                </Box>
                <Facts rows={[[ADVISORY_COPY.labels.why, pickupNotTestedWhy(advisory.pickups)], [ADVISORY_COPY.labels.cost, words.cost]]} />
            </Box>;
        }
        case 'output-line-fallback':
        case 'output-line-blocked':
            return <Box sx={{ display: 'grid', gap: 2 }}>
                {advisory.groups.map(({ kind, drops }) => {
                    const words = ADVISORY_COPY.outputLineFallback[kind];
                    return <Box key={kind}>
                        {advisory.kind === 'output-line-fallback' && <Typography variant="subtitle2">{words.title}</Typography>}
                        <Box component="ul" sx={{ my: 0.5, pl: 2.5 }}>
                            {drops.map(drop => {
                                const sink = inserters.find(row => row.id === drop.inserter)?.sink;
                                return <Typography component="li" variant="body2" key={`${drop.inserter}/${drop.copy}`}>
                                    {outputDropFact(drop, sink?.type === 'belt' ? sink.id : undefined)}
                                </Typography>;
                            })}
                        </Box>
                        <Facts rows={[[ADVISORY_COPY.labels.why, words.why], [ADVISORY_COPY.labels.fix, words.fix]]} />
                    </Box>;
                })}
            </Box>;
        case 'shared-drill-slots':
            return <Facts rows={sharedDrillSlotsRows(advisory.shared, itemLabel)} />;
        case 'shared-item-slots':
            return <Facts rows={sharedItemSlotsRows(advisory.shared, itemLabel)} />;
        case 'machine-prototype':
            return <Box sx={{ display: 'grid', gap: 1 }}>
                {advisory.machines.map(machine => <Typography variant="body2" key={machine.machine_id}>{machine.message}</Typography>)}
            </Box>;
        default:
            // the engine's words, whole: they say what and what to do in each sentence
            return <Typography variant="body2">{advisory.text}</Typography>;
    }
}

/** Tiles of a belt seen from above, with chevrons the way it moves */
function BeltTiles({ x, y, count, direction, size, fill, edge, chevron }: {
    x: number; y: number; count: number; direction: 'right' | 'down'; size: number; fill: string; edge: string; chevron: string;
}) {
    const tiles: ReactNode[] = [];
    for (let i = 0; i < count; i++) {
        const tx = direction === 'right' ? x + i * size : x;
        const ty = direction === 'down' ? y + i * size : y;
        const c = size / 2;
        const points = direction === 'right'
            ? `${tx + c - 4},${ty + c - 6} ${tx + c + 3},${ty + c} ${tx + c - 4},${ty + c + 6}`
            : `${tx + c - 6},${ty + c - 4} ${tx + c},${ty + c + 3} ${tx + c + 6},${ty + c - 4}`;
        tiles.push(<g key={i}>
            <rect x={tx} y={ty} width={size} height={size} fill={fill} stroke={edge} />
            <polyline points={points} fill="none" stroke={chevron} strokeWidth={2} />
        </g>);
    }
    return <>{tiles}</>;
}

/**
 * The shape the advisory is about, from above: the inserters drop onto a short belt of `tiles` tiles that side-loads onto
 * the other belt, which is fed from behind; other inserters drop onto the other belt further on. At most four tiles of the
 * short belt are drawn; the count says how many it has.
 */
/** The kinds and qualities of a group's inserters, each pair once, in the group's order; omitted fields are the stack inserter and Legendary */
function kindsOf(rows: readonly (Pick<InserterFormData, 'prototype' | 'quality'> | undefined)[]): { prototype: string; quality: string }[] {
    const pairs = rows.map(row => ({ prototype: row?.prototype ?? 'stack-inserter', quality: row?.quality ?? 'legendary' }));
    return pairs.filter((pair, index) => pairs.findIndex(other => other.prototype === pair.prototype && other.quality === pair.quality) === index);
}

function SideLoadDrawing({ tiles, inserters, kinds }: { tiles: number; inserters: number[]; kinds: { prototype: string; quality: string }[] }) {
    const theme = useTheme();
    const arrow = `advisory-arrow-${useId().replace(/:/g, '')}`;
    const words = ADVISORY_COPY.sideLoadedDrop;
    const T = 28;
    const lines = idLines(inserters);
    const shown = Math.max(Math.min(tiles, 4), 1);
    // room for the inserters' numbers beside the short belt, a line each
    const top = 18 + Math.max(0, (lines.length - 1) * 16 - (shown - 1) * T);
    const belt_y = top + shown * T;
    const short_x = 20 + 7 * T;
    const other_x = 20 + 11 * T;
    const width = 460;
    const height = belt_y + T + 30;
    const c = {
        text: theme.palette.text.primary, muted: theme.palette.text.secondary, edge: alpha(theme.palette.text.primary, 0.35),
        belt: alpha(theme.palette.text.primary, 0.08), chevron: alpha(theme.palette.text.primary, 0.55), warn: theme.palette.warning.main,
    };
    // the group's own kinds, side by side and right-aligned at the arrow, each with its quality pip; the drawing widens
    // to the left to keep room for the numbers before them
    const kindX = (index: number) => short_x - T - 26 - (kinds.length - 1 - index) * (T + 4);
    const text_x = kindX(0) - 6;
    const left = Math.min(0, text_x - 120);
    // on a narrow window it scrolls sideways rather than shrink its words below reading size
    return <ScrollX label={words.drawingRegion} min_width={DRAWING_MIN_WIDTH} sx={{ m: 0 }}>
        <svg viewBox={`${left} 0 ${width - left} ${height}`} width="100%" style={{ maxWidth: 540, display: 'block' }} role="img" aria-label={words.drawing(inserters, tiles)}>
            <defs>
                <marker id={arrow} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                    <path d="M0,0 L10,5 L0,10 z" fill={c.text} />
                </marker>
            </defs>
            <g aria-hidden>
                {/* the other belt, fed from behind */}
                <BeltTiles x={20} y={belt_y} count={14} direction="right" size={T} fill={c.belt} edge={c.edge} chevron={c.chevron} />
                <text x={20} y={belt_y + T + 18} fontSize={12} fill={c.muted}>{words.otherBelt}</text>
                {/* the short belt and the side-load */}
                <BeltTiles x={short_x} y={top} count={shown} direction="down" size={T} fill={alpha(c.warn, 0.12)} edge={c.warn} chevron={c.warn} />
                <rect x={short_x - 1} y={belt_y} width={T + 2} height={T} fill="none" stroke={c.warn} strokeWidth={2} strokeDasharray="4 3" />
                <path d={`M ${short_x + T + 8} ${top} h 6 V ${belt_y} h -6`} fill="none" stroke={c.muted} />
                <text x={short_x + T + 20} y={top + (belt_y - top) / 2 + 4} fontSize={12} fill={c.muted}>{words.tiles(tiles)}</text>
                {/* the inserters of the advisory, dropping onto the short belt's first tile */}
                {kinds.map((kind, index) => <g key={`${kind.prototype}|${kind.quality}`} data-kind={kind.prototype} data-quality={kind.quality}>
                    <InserterIcon value={kind} size={T} svg_position={{ x: kindX(index), y: top }} />
                </g>)}
                <line x1={short_x - 24} y1={top + T / 2} x2={short_x - 2} y2={top + T / 2} stroke={c.text} strokeWidth={1.5} markerEnd={`url(#${arrow})`} />
                <text x={text_x} y={top + T / 2 + 4} fontSize={13} fontWeight={700} fill={c.text} textAnchor="end">
                    {lines.map((text, index) => <tspan key={index} x={text_x} dy={index === 0 ? 0 : 16}>{text}</tspan>)}
                </text>
                {/* other inserters dropping onto the other belt further on */}
                {/* a schematic inserter: the drawing does not know which inserters these are */}
                <g data-kind="schematic" fill="none" stroke={c.muted} strokeWidth={1.5}>
                    <rect x={other_x + 6} y={belt_y - T - 2} width={T - 12} height={T - 12} rx={2} />
                    <line x1={other_x + T / 2} y1={belt_y - T - 2} x2={other_x + T / 2} y2={belt_y - T - 8} />
                </g>
                <line x1={other_x + T / 2} y1={belt_y - 12} x2={other_x + T / 2} y2={belt_y + 6} stroke={c.muted} strokeWidth={1.5} markerEnd={`url(#${arrow})`} />
                <text x={other_x + T + 6} y={belt_y - 14} fontSize={12} fill={c.muted}>{words.others}</text>
            </g>
        </svg>
    </ScrollX>;
}
