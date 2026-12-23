import { Box, Button, IconButton, Typography } from '@mui/material';
import Close from '@mui/icons-material/Close';
import ExpandLess from '@mui/icons-material/ExpandLess';
import ExpandMore from '@mui/icons-material/ExpandMore';
import type { ImportInputs } from 'clock-generator/browser';
import type { ItemRef } from 'clock-generator/light';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { useImportSession } from './useImportSession';
import type { SessionRow, Stop, StopState } from '@/utils/importSessionModel';
import { laneItemAt } from '@/utils/questionLayoutFeed';
import { lineAtPlace } from '@/utils/selectionIds';
import type { PastedBlueprint } from '@/worker/types';
import { EntitySelector } from '@/components/EntitySelector';
import { ImportPairedEditor, type PairLayout } from './ImportPairedEditor';
import { useGameNames } from '@/hooks/useGameNames';
import { HEADING_ARROW, PART_WORDS, sessionValueText, STATE_TEXT } from './importPanelWords';
import { SUBJECT_HEADING } from './importPicture';

/** The subject's heading: the one the dialog focuses, and the place Back sits on a return visit */
export function SubjectHeading({ text, back, active = true, extra }: { text: string; back: (() => void) | null; active?: boolean; extra?: ReactNode }) {
    return <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
        {back && <Button size="small" onClick={back}>Back</Button>}
        <Typography variant="h6" component="h3" id={active ? SUBJECT_HEADING : undefined} tabIndex={-1} sx={{ fontSize: '1.05rem', outline: 'none', '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' } }}>{text}</Typography>
        {extra}
    </Box>;
}

type Session = ReturnType<typeof useImportSession>;

interface EditorProps {
    stop: Stop;
    rows: readonly SessionRow[];
    pasted: PastedBlueprint;
    pair: (PairLayout & { reference: unknown }) | null;
    nameOf: (stop: Stop, row?: SessionRow) => string;
    answers: ImportInputs['answers'];
    onAnswer: (key: string, value: string | ItemRef | null) => void;
    onClearAnswer: (key: string) => void;
    item_names: readonly string[];
    mined_item_names: readonly string[];
    session: Session;
    narrow: boolean;
    onFocusLane: (lane: 1 | 2 | null) => void;
    back: (() => void) | null;
    back_to_review: boolean;
    onGo: (stop: Stop) => void;
    /** This stop still holds an open answer: Next waits, and says so */
    next_waits: boolean;
}

/**
 * The current subject below the picture: its heading with the belt's way, the other parts of the same belt as links, and
 * the paired editor. A subject a recheck took away is said so, with the scope and a link to the next requirement.
 */
export function Editor({ stop, rows, pasted, pair, nameOf, answers, onAnswer, onClearAnswer, item_names, mined_item_names, session, narrow, onFocusLane, back, back_to_review, onGo, next_waits }: EditorProps) {
    const state = session.stops.find(it => JSON.stringify(it.stop) === JSON.stringify(stop));
    const own = rows.filter(row => state?.keys.includes(row.key));
    const place = stop.kind === 'belt' || stop.kind === 'drill' ? stop.place : null;
    const parts = stop.kind === 'belt' ? session.stops.filter(it => it.stop.kind === 'belt' && it.stop.place === stop.place) : [];
    // a belt's items stay to see while the belt is there, asked or not; any other part with nothing left was taken away
    const gone = own.length === 0 && (stop.kind !== 'belt' || stop.part !== 'items' || lineAtPlace({ layout: pasted.layout }, stop.place) === null);
    const lost = useLostFields(stop, own, row => row.lane !== undefined && row.kind !== 'output-end' ? `${nameOf(stop, row)}, lane ${row.lane}` : nameOf(stop, row));
    const scope = pasted.selection ? ` (${pasted.selection.units.length} ${pasted.selection.units.length === 1 ? 'unit' : 'units'} selected)` : '';
    const heading = stop.kind === 'belt' && pair?.heading ? <><span aria-hidden="true">{HEADING_ARROW[pair.heading]} </span>{pair.heading[0].toUpperCase() + pair.heading.slice(1)}</> : null;
    const first_open = session.first_open;
    return <Box role="region" aria-label="Question" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <SubjectHeading text={nameOf(stop, own[0])} back={back} extra={<>
            {heading && <Typography variant="body2" color="text.secondary">{heading}</Typography>}
            {back_to_review && <Button size="small" onClick={() => back?.()}>Back to review</Button>}
        </>} />
        {parts.length > 1 && <Box component="nav" aria-label={`Parts of belt ${place}`} sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
            {parts.map(({ stop: part, open }) => part.kind === 'belt' && <Button key={part.part} size="small" variant={part.part === (stop.kind === 'belt' ? stop.part : null) ? 'contained' : 'text'}
                aria-current={JSON.stringify(part) === JSON.stringify(stop) ? 'true' : undefined} onClick={() => onGo(part)}>
                {PART_WORDS[part.part]}{open && <Box component="span" sx={{ ml: 0.5 }} aria-label=", open">{STATE_TEXT.open.mark}</Box>}
            </Button>)}
        </Box>}
        {(gone || lost.length > 0) && <Box role="status" data-subject-removed="">
            <Typography variant="body2">{gone ? nameOf(stop) : lost.join('; ')} {gone || lost.length === 1 ? 'has' : 'have'} nothing to answer in the selected scope{scope}: the last check took {gone || lost.length === 1 ? 'it' : 'them'} away.</Typography>
            {first_open && <Button size="small" onClick={() => onGo(first_open)}>Go to {nameOf(first_open)}</Button>}
        </Box>}
        {!gone && <ImportPairedEditor part={stop.kind === 'belt' ? stop.part : stop.kind === 'drill' ? 'drill' : 'key'} rows={own} pair={pair}
            laneItem={(first, lane) => laneItemAt(session.source, first, lane)} cut_lanes={pasted.selection?.lanes ?? []} questions={pasted.questions}
            narrow={narrow} answers={answers} onAnswer={onAnswer} onClearAnswer={onClearAnswer} item_names={item_names} mined_item_names={mined_item_names}
            drafts={session.drafts} onFocusLane={onFocusLane}
            onOpenDrill={() => { const drill = session.stops.find(it => it.stop.kind === 'drill'); if (drill) onGo(drill.stop); }} />}
        {next_waits && <Typography id="import-next-waits" variant="caption" color="text.secondary">Next waits for the open {own.length === 1 ? 'field' : 'fields'} here.</Typography>}
    </Box>;
}

/**
 * The fields of this visit that a recheck took away while others of the same subject stay (one underground entrance of
 * two, the rate of one lane), by the names they had: kept until the user moves to another subject
 */
function useLostFields(stop: Stop, own: readonly SessionRow[], nameOfRow: (row: SessionRow) => string): string[] {
    const stop_id = JSON.stringify(stop);
    const keys = own.map(row => row.key).join();
    const [visit, setVisit] = useState(() => ({ stop_id, keys, names: new Map(own.map(row => [row.key, nameOfRow(row)])), lost: [] as string[] }));
    if (visit.stop_id !== stop_id) {
        setVisit({ stop_id, keys, names: new Map(own.map(row => [row.key, nameOfRow(row)])), lost: [] });
    } else if (visit.keys !== keys) {
        const now = new Set(own.map(row => row.key));
        const names = new Map([...visit.names, ...own.map(row => [row.key, nameOfRow(row)] as const)]);
        const lost = [...new Set([...visit.lost, ...[...visit.names.keys()].filter(key => !now.has(key))])].filter(key => !now.has(key));
        setVisit({ stop_id, keys, names, lost });
    }
    // with every field gone the whole subject is said to be gone instead
    return own.length === 0 ? [] : visit.lost.map(key => visit.names.get(key) ?? key);
}

/** The defaults the import applies untouched, each with the way to change it: a default is never written as an answer */
export function DefaultsList({ rows, stops, nameOf, onEdit }: { rows: readonly SessionRow[]; stops: readonly StopState[]; nameOf: (stop: Stop, row?: SessionRow) => string; onEdit: (stop: Stop) => void }) {
    const { itemLabel } = useGameNames();
    const defaults = rows.filter(row => row.source === 'default' && row.kind !== 'lane-supply');
    if (defaults.length === 0) return null;
    return <Box role="group" aria-label="Defaults the import uses">
        <Typography variant="subtitle2">Defaults the import uses</Typography>
        <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
            {defaults.map(row => {
                const stop = stops.find(state => state.keys.includes(row.key))?.stop;
                if (stop === undefined) return null;
                const name = nameOf(stop, row);
                return <li key={row.key}><Typography variant="body2" component="span">{name}: {sessionValueText(row, itemLabel)}</Typography>
                    <Button size="small" aria-label={`Edit ${name}`} onClick={() => onEdit(stop)}>Edit</Button></li>;
            })}
        </Box>
    </Box>;
}

type FindOption = { type: 'belt'; id: number; label: string; icon: string };

/** Find a belt: every belt line of the whole paste by its number, Open or All, in the shared inline list */
export function FindBelt({ id, lines, stops, onPick, onClose }: {
    id: string; lines: readonly { first: number; place: number }[]; stops: readonly StopState[]; onPick: (place: number) => void; onClose: () => void;
}) {
    const open = new Set(stops.flatMap(state => state.open && state.stop.kind === 'belt' ? [state.stop.place] : []));
    const options: FindOption[] = [...new Map(lines.map(line => [line.place, line])).values()].sort((a, b) => a.place - b.place)
        .map(line => ({ type: 'belt', id: line.place, label: `Belt ${line.place}`, icon: 'transport-belt' }));
    return <Box id={id} role="region" aria-label="Find a belt" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, p: 1, bgcolor: 'background.paper', height: '100%', minHeight: 0 }}>
        <Box sx={{ display: 'flex', alignItems: 'center' }}>
            <Typography variant="subtitle2" sx={{ flex: '1 1 auto' }}>Find a belt</Typography>
            <IconButton size="small" aria-label="Close Find a belt" onClick={onClose}><Close fontSize="small" /></IconButton>
        </Box>
        <EntitySelector<FindOption, 'done'> options={options} value={null} label="Find a belt" onChange={option => onPick(option.id)}
            list={{ status: option => open.has(option.id) ? 'open' : 'done', status_text: { open: 'Open', done: 'Done' }, height: 300 }} />
    </Box>;
}

/**
 * The picture's area: it takes the height the dialog leaves (measured, so the canvas fills it), folds to a strip on a short
 * window, and holds Find a belt at its right edge (wide) or over it (narrow)
 */
export function ImportPictureArea({ folded, grows, title, arrow, expanded, short, onExpand, find, narrow, children }: {
    folded: boolean; grows: boolean; title: string; arrow?: string; expanded: boolean; short: boolean; onExpand: () => void;
    find: ReactNode; narrow: boolean; children: (height: number) => ReactNode;
}) {
    const area = useRef<HTMLDivElement>(null);
    const [height, setHeight] = useState(400);
    useLayoutEffect(() => {
        const element = area.current;
        if (element === null || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(() => { const measured = Math.floor(element.clientHeight); if (measured > 0) setHeight(measured); });
        observer.observe(element);
        return () => observer.disconnect();
    }, [folded]);
    const strip = short && <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 44 }}>
        <Typography variant="body2" sx={{ flex: '1 1 auto' }}>{arrow && <span aria-hidden="true">{arrow} </span>}{title}</Typography>
        <Button size="small" onClick={onExpand} aria-expanded={expanded} startIcon={expanded ? <ExpandLess /> : <ExpandMore />}>{expanded ? 'Fold map' : 'Expand map'}</Button>
    </Box>;
    if (folded) return strip;
    return <>
        {strip}
        <Box sx={{ display: 'flex', gap: 1, flex: grows ? '1 1 0' : '0 1 38%', minHeight: 160, position: 'relative' }}>
            <Box ref={area} sx={{ flex: '1 1 auto', minWidth: 0, minHeight: 0 }}>{children(height)}</Box>
            {find && <Box sx={narrow ? { position: 'absolute', inset: 0, zIndex: 2, boxShadow: 4 } : { width: 322, flex: '0 0 322px', minHeight: 0, overflow: 'auto' }}>{find}</Box>}
        </Box>
    </>;
}
