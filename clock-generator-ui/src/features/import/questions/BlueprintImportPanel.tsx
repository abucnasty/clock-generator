import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Alert, Box, Button, Chip, Typography } from '@mui/material';
import type { ImportCutLane, ImportEntity, ImportNote } from 'clock-generator/browser';
import { sameItem } from 'clock-generator/light';
import { useImportActions, useImportState } from './useImport';
import { useGameNames } from '@/hooks/useGameNames';
import { useImportSession } from './useImportSession';
import { escapeIsAbove } from '@/utils/escapeOrder';
import {
    duplicateNoteText, entitiesByNumber, entityName, GROUPED_NOTE, noteText, NOTES_HEADING, PLEASE_CHECK, questionText,
    type BlueprintNoteValues,
} from '@/utils/blueprintPaste';
import { sentenceStart } from '@/utils/entityLabel';
import { beltPair, openRowsOf, type ReviewFilter, type SessionLayout, type SessionRow, type Stop } from '@/utils/importSessionModel';
import { pictureOf } from '@/utils/questionLayoutFeed';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { WithQuality } from '@/controls/QualityBadge';
import { PartPicker, ProductPicker, type CutLaneAsk } from './PartPicker';
import { partTintsOf } from '@/utils/partTints';
import { announceText } from '@/utils/announcer';
import { namesOfEnds, type NamedEntity } from '@/utils/entityMentions';
import { entityAtPicture, lineUnderHand, outlineToWhole, pictureKeyOf, toEntityNumber, type MessageEntity } from '@/utils/selectionIds';
import { LayoutView } from '@/components/LayoutView';
import type { LayoutRouteMode } from '@/components/LayoutRouteView';
import { ResearchProfileSelect } from '@/components/ResearchProfileSelect';
import { ImportReviewPanel } from './ImportReviewPanel';
import { ImportSettingsButton, ImportSettingsPanel } from './ImportSettingsPanel';
import { circuitFilterRows, HEADING_ARROW, PART_WORDS } from './importPanelWords';
import { fixedBeltsOf, reviewSummariesOf, routeAnswersOf, SUBJECT_HEADING, useImportPicture } from './importPicture';
import { LinkedText, PictureLink } from './PictureLink';
import { PictureLinksContext } from './usePictureLinks';
import { DefaultsList, Editor, FindBelt, ImportPictureArea, SubjectHeading } from './ImportPanelParts';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';

const EDITOR_ID = 'import-editor';
/** The notes shown at a time once the user opens them */
const NOTES_PAGE = 50;
const NEXT_WAITS_ID = 'import-next-waits';

interface BlueprintImportPanelProps {
    /** The dialog's rows for Import settings (Plan as, the setpoint, the lists, the notes) */
    settings?: ReactNode;
    /** Where Review all and Next go: the dialog's footer, between Cancel and Import. Absent: under the editor */
    footer?: HTMLElement | null;
    /** Where Find a belt goes when the dialog is wide; absent, it opens over the picture */
    narrow?: boolean;
    /** A short window (a phone held sideways, a big zoom, a keyboard): the picture folds to a strip */
    short?: boolean;
}


/**
 * The confirm dialog of a pasted blueprint, inside the dialog's frame: the research profile and Import settings in a bar,
 * the whole paste drawn across the width, and below it one subject at a time (the scope, a belt's two lanes, a drill,
 * Review all or Import settings). Nothing moves until the user presses Next or picks another place; Review all is optional.
 */
export function BlueprintImportPanel({ settings, footer, narrow = false, short = false }: BlueprintImportPanelProps) {
    const { pasted, profiles, profile_id, answers, first_blocker, blocked = false, filter_edits, item_names, mined_item_names = [], unit_outline = null,
        ground_inserters, requested_product, product_scope, paste_key = '', checking = false, copies } = useImportState();
    const { onProfileChange, onAnswer, onClearAnswer, onStaleAnswers, onFilterEdit, onSelectUnits, onSelectProduct, onRateDraftsChange } = useImportActions();
    const { itemLabel } = useGameNames();
    const section_units = product_scope ?? pasted.selection?.units ?? [];
    const scope_key = section_units.join(',');
    const selection_key = JSON.stringify([scope_key, pasted.selection?.product]);
    const picking = onSelectUnits !== undefined && pasted.parts.length >= 2;
    const choosing_product = onSelectProduct !== undefined;
    const session = useImportSession({ pasted, answers, selection_key, paste_key, starts_at_scope: picking || choosing_product, copies, onRateDraftsChange, onStaleAnswers });
    const { rows, stops, navigation, next, current_open } = session;
    const current = navigation.current.stop;
    const picture = pictureOf(pasted);
    const [focused_lane, setFocusedLane] = useState<1 | 2 | null>(null);
    const [map_open, setMapOpen] = useState(false);
    const [find_open, setFindOpen] = useState(false);
    const live = useRef<HTMLDivElement>(null);

    const nameOf = useCallback((stop: Stop, row?: SessionRow): string => {
        switch (stop.kind) {
            case 'scope': return 'Section to clock';
            case 'product': return 'Product';
            case 'drill': return `Drill ${stop.place}`;
            case 'review': return 'Review all';
            case 'settings': return 'Import settings';
            case 'key': { const question = row?.question ?? rows.find(it => it.key === stop.key)?.question; return question ? questionText(question, itemLabel) : stop.key; }
            case 'belt': {
                if (stop.part === 'items') return `Belt ${stop.place}`;
                if (stop.part === 'end') {
                    const entrance = row?.entrance ?? rows.find(it => it.kind === 'output-end' && it.subject.place === stop.place)?.entrance;
                    return `Belt ${stop.place}, underground entrance ${entrance ?? ''}`.trim();
                }
                return `Belt ${stop.place}, ${PART_WORDS[stop.part].toLowerCase()}`;
            }
        }
    }, [rows, itemLabel]);

    // the entity of the link followed last, marked in the picture until the user moves on; each following is a request of its own
    const links = useContext(PictureLinksContext);
    const [followed, setFollowed] = useState<{ entity: MessageEntity; request: number } | null>(null);
    const requests = useRef(0);
    const mark = useMemo(() => {
        const place = followed === null ? null : links?.placeOf(followed.entity) ?? null;
        return place === null ? null : { place, request: followed!.request };
    }, [followed, links]);
    useEffect(() => {
        if (links === null) return;
        links.show.current = (entity, name) => {
            setFollowed({ entity, request: ++requests.current });
            if (short) setMapOpen(true);
            // on a phone Find a belt covers the picture
            if (narrow) setFindOpen(false);
            announceText(live.current, `Moved to ${name}`);
        };
        return () => { links.show.current = null; };
    }, [links, short, narrow]);

    // a deliberate move puts the focus on the subject's heading and says where it went; an answer or a recheck moves nothing
    const moved = useRef(false);
    const go = (move: () => void) => { moved.current = true; move(); };
    const stop_id = JSON.stringify(current);
    useEffect(() => {
        if (!moved.current) return;
        moved.current = false;
        setFollowed(null);
        document.getElementById(SUBJECT_HEADING)?.focus();
        const open = openRowsOf(rows, session.blocking_drafts).length;
        if (live.current) live.current.textContent = `Moved to ${nameOf(current)}, ${open} open ${open === 1 ? 'answer' : 'answers'}`;
    }, [stop_id]); // eslint-disable-line react-hooks/exhaustive-deps

    const { feed, lines, drills, route_pieces, entrances } = useImportPicture(pasted, paste_key);
    const placeOfLine = (first: number) => lines.find(line => line.first === first)?.place;
    const openBelt = (place: number, prefer?: Stop & { kind: 'belt' }) => {
        const parts = stops.filter(state => state.stop.kind === 'belt' && state.stop.place === place);
        const stop = prefer ?? parts.find(state => state.open)?.stop ?? parts[0]?.stop ?? { kind: 'belt', place, part: 'items' };
        go(() => session.goTo(stop));
    };
    const scope_stop: Stop = { kind: 'scope' };
    const change_scope = (picking || choosing_product) && <Box>
        <Button size="small" onClick={() => go(() => session.goTo(scope_stop))}>Change the section to clock</Button>
    </Box>;
    // a cut lane's open question: its belt's items, or the first drill that waits on its ore
    const openLane = (lane: ImportCutLane, asked: CutLaneAsk) => {
        const drill = asked === 'drill' ? stops.find(state => state.stop.kind === 'drill' && state.open) : undefined;
        if (drill !== undefined) { go(() => session.goTo(drill.stop)); return; }
        const place = placeOfLine(lane.line);
        if (place !== undefined) openBelt(place, { kind: 'belt', place, part: 'items' });
    };
    const view: 'scope' | 'editor' | 'review' | 'settings' = current.kind === 'scope' || current.kind === 'product' ? 'scope' : current.kind === 'review' ? 'review' : current.kind === 'settings' ? 'settings' : 'editor';

    // the picture: the whole paste at every selection, so its extent stays still across picks
    const outline = unit_outline === null ? null : outlineToWhole(pasted, unit_outline);
    // the drawing's scene is built once per paste: its inputs keep their identity while their content stays the same
    const tints_key = JSON.stringify([paste_key, picking, choosing_product, picking ? null : requested_product ?? null, pasted.parts.map(part => part.units), pasted.products?.map(choice => choice.units)]);
    const part_tints = useMemo(() => picking || choosing_product ? partTintsOf(pasted, picking ? undefined : requested_product) : null,
        [tints_key]); // eslint-disable-line react-hooks/exhaustive-deps
    const ground_key = JSON.stringify(ground_inserters ?? []);
    const ground = useMemo(() => ground_inserters ?? [], [ground_key]); // eslint-disable-line react-hooks/exhaustive-deps
    const [preview, setPreview] = useState<readonly number[] | null>(null);
    const [boxed, setBoxed] = useState<string | null>(null);
    const unitsOfMachines = (ids: readonly number[]) => {
        const numbers = new Set(ids.map(id => entityAtPicture(picture, 'machine', id)));
        return pasted.units.filter(unit => unit.machines.some(number => numbers.has(number))).map(unit => unit.key).sort((a, b) => a - b);
    };
    const selectUnits = (keys: readonly number[]) => { if (!(section_units.length === keys.length && keys.every(key => section_units.includes(key)))) onSelectUnits?.(keys); };
    const box = picking ? {
        onPreview: (ids: readonly number[] | null) => setPreview(ids === null ? null : unitsOfMachines(ids).length > 0 ? unitsOfMachines(ids) : null),
        onCommit: (ids: readonly number[]) => {
            const keys = unitsOfMachines(ids);
            // a box that holds no machine keeps the selection
            if (keys.length === 0) return;
            setFollowed(null);
            setBoxed(keys.join(','));
            selectUnits(keys);
        },
    } : undefined;
    const counted_units = preview ?? (boxed !== null && boxed === scope_key ? section_units : null);
    const shown_units = choosing_product && !sameItem(pasted.selection?.product, requested_product) ? product_scope : pasted.selection?.units;
    const taken_units = preview ?? shown_units ?? [];
    const taken = useMemo(() => (picking || choosing_product) && taken_units.length > 0 ? new Map(pasted.units.filter(unit => taken_units.includes(unit.key)).flatMap(unit =>
        [...unit.machines, ...unit.chests, ...unit.drills, ...unit.inserters].flatMap(number => { const key = pictureKeyOf(picture, number); return key === null ? [] : [[key, unit.key] as const]; }))) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [picking, choosing_product, taken_units.join(','), paste_key, pasted.units]);
    const pickSection = (section: number) => {
        if (picking) {
            const part = pasted.parts[section - 1];
            if (part !== undefined) selectUnits(part.units);
        } else if (choosing_product) {
            const choice = pasted.products?.[section - 1];
            if (choice !== undefined && choice.unavailable === undefined && !sameItem(choice.item, requested_product)) onSelectProduct(choice.item);
        }
    };
    const pickMachine = (id: number) => {
        const number = entityAtPicture(picture, 'machine', id);
        const unit = number === null ? undefined : pasted.units.find(candidate => candidate.machines.includes(number));
        if (unit === undefined) return;
        if (picking) { const part = pasted.parts.find(candidate => candidate.key === unit.part); if (part) pickSection(pasted.parts.indexOf(part) + 1); return; }
        const choices = pasted.products?.filter(choice => choice.units.includes(unit.key) && choice.unavailable === undefined);
        if (choosing_product && choices?.length === 1 && !sameItem(choices[0].item, requested_product)) onSelectProduct(choices[0].item);
    };

    const active_pair = current.kind === 'belt' ? beltPair(picture.layout as SessionLayout, current.place, navigation.current.reference ?? undefined) : null;
    const answers_map = routeAnswersOf(rows, session.source, lines);
    const route: LayoutRouteMode = {
        route_pieces, lines, drills, unpaired_output_entrances: entrances, subjects: view === 'scope' ? 'scope' : 'questions',
        active: active_pair === null ? null : {
            first: active_pair.first, ...(focused_lane !== null && { lane: focused_lane }),
            ...(navigation.current.reference !== null && { reference: navigation.current.reference }),
        },
        answers: answers_map, view: navigation.current.view, onViewChange: view => session.update({ view }),
        mark, onFocusMove: () => setFollowed(null),
        onActivate: (subject, pick) => {
            setFollowed(null);
            if (subject.kind === 'section' && subject.id !== undefined) { pickSection(subject.id); return; }
            if (subject.kind === 'machine' && subject.id !== undefined) { if (view === 'scope') pickMachine(subject.id); return; }
            if (subject.kind === 'drill') { go(() => session.goTo({ kind: 'drill', place: subject.order })); return; }
            const first = subject.first;
            const place = first === undefined ? undefined : placeOfLine(first);
            if (place === undefined) return;
            setFocusedLane(pick?.lane ?? null);
            if (subject.kind === 'entrance') { openBelt(place, { kind: 'belt', place, part: 'end' }); return; }
            openBelt(place);
            if (pick !== null) session.update({ reference: { x: pick.x, y: pick.y } });
        },
    };

    const settings_checks = onFilterEdit ? circuitFilterRows(pasted, filter_edits).length : 0;
    const toggleSettings = () => go(() => current.kind === 'settings' && session.back ? session.back() : session.goTo({ kind: 'settings' }));
    const toggleReview = () => go(() => current.kind === 'review' && session.back ? session.back() : session.goTo({ kind: 'review' }));
    const back_to_review = navigation.history.at(-1)?.stop.kind === 'review';

    useEffect(() => {
        if (first_blocker === undefined) return;
        first_blocker.current = () => {
            const stop = session.first_open;
            if (stop === null) return;
            if (JSON.stringify(stop) === stop_id) document.getElementById(SUBJECT_HEADING)?.focus();
            else go(() => session.goTo(stop));
        };
        return () => { first_blocker.current = null; };
    });

    // Escape closes Find a belt first, wherever the focus is in the dialog (the footer's Cancel too), before the dialog
    // closes, and after a menu or popover above it or the box mode, whose listener on the window comes first
    const root = useRef<HTMLDivElement>(null);
    const drawer_open = find_open && narrow;
    useEffect(() => {
        if (!drawer_open) return;
        const onKey = (event: KeyboardEvent) => {
            const view = root.current;
            if (event.key !== 'Escape' || view === null || escapeIsAbove(event, view)) return;
            // a dialog opened over this one keeps its own Escape
            const dialog = event.target instanceof Element ? event.target.closest('[role="dialog"]') : null;
            if (dialog !== null && !dialog.contains(view)) return;
            event.stopPropagation();
            setFindOpen(false);
        };
        document.addEventListener('keydown', onKey, true);
        return () => document.removeEventListener('keydown', onKey, true);
    }, [drawer_open]);
    const map_folded = short && !map_open;
    // the lower part takes the rest of the height, except for the editor under an open map; with the map folded to a strip it grows too
    const lower_grows = view !== 'editor' || map_folded;
    const nothing_open = !stops.some(state => state.open);

    const footer_buttons = <>
        <Button color="inherit" aria-pressed={view === 'review'} onClick={toggleReview}>Review all</Button>
        <Button variant="outlined" color="secondary" disabled={checking || next === null || current_open} aria-describedby={current_open ? NEXT_WAITS_ID : undefined}
            onClick={() => go(session.goNext)} style={next === null ? { visibility: 'hidden' } : undefined} aria-hidden={next === null ? true : undefined}>
            {next === null ? 'Next' : `Next: ${nameOf(next.stop)}`}
        </Button>
    </>;

    return <Box ref={root} data-blueprint-import="" sx={{ display: 'flex', flexDirection: 'column', gap: 1, flex: '1 1 auto', minHeight: 0, overflowX: 'clip' }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
            <ResearchProfileSelect compact entries={profiles} value={profile_id} onChange={onProfileChange} label="Research profile" full_width={false} />
            <Box sx={{ flex: '1 1 auto' }} />
            <ImportSettingsButton checks={settings_checks} open={view === 'settings'} onClick={toggleSettings} />
        </Box>
        <Box component="nav" aria-label="Skip links" sx={{ '& a:not(:focus-visible)': VISUALLY_HIDDEN, display: 'flex', gap: 1 }}>
            <a href={`#${EDITOR_ID}`} onClick={event => { event.preventDefault(); document.getElementById(SUBJECT_HEADING)?.focus(); }}>Skip to question</a>
            <a href="#import-find" onClick={event => { event.preventDefault(); setFindOpen(true); requestAnimationFrame(() => document.querySelector<HTMLElement>('#import-find input')?.focus()); }}>Find by name</a>
        </Box>
        <ImportPictureArea folded={map_folded} grows={!lower_grows} title={nameOf(current)} arrow={active_pair?.heading ? HEADING_ARROW[active_pair.heading] : undefined}
            onExpand={() => setMapOpen(open => !open)} expanded={map_open} short={short} shown={followed?.request}
            find={find_open ? <FindBelt id="import-find" lines={lines} stops={stops} onPick={place => { openBelt(place); if (narrow) setFindOpen(false); }} onClose={() => setFindOpen(false)} /> : null}
            narrow={narrow}>
            {height => <LayoutView unit_outline={outline} part_tints={part_tints} box={box} taken={taken} machines={feed.machines} inserters={feed.inserters} belts={feed.belts}
                chests={feed.chests} drills={feed.drills} not_clocked={feed.not_clocked} left_out_drills={feed.left_out_drills} ground_inserters={ground} orbits={null}
                selection={null} onSelectionChange={() => {}} height={height} route={route} />}
        </ImportPictureArea>
        <Box id={EDITOR_ID} sx={{ flex: lower_grows ? '1 1 0' : '0 1 auto', minHeight: 0, maxHeight: lower_grows ? undefined : '55%', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 1, pr: 0.5 }}>
            <Box ref={live} aria-live="polite" sx={VISUALLY_HIDDEN} />
            {view === 'scope' && <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                <SubjectHeading text="Section to clock" back={session.back ? () => go(session.back!) : null} />
                {picking && <PartPicker pasted={pasted} answers={answers} onAnswer={onAnswer} onClearAnswer={onClearAnswer} onOpenLane={openLane} drafts={session.drafts} onSelect={onSelectUnits} counted={counted_units} product_scope={product_scope} />}
                {choosing_product && <ProductPicker pasted={pasted} answers={answers} onAnswer={onAnswer} onClearAnswer={onClearAnswer} onOpenLane={openLane} drafts={session.drafts} onSelect={onSelectProduct} requested={requested_product ?? null} within_section={product_scope !== undefined} />}
                {session.first_open && <Box><Button size="small" variant="outlined" onClick={() => go(() => session.goTo(session.first_open!))}>Go to {nameOf(session.first_open)}</Button></Box>}
            </Box>}
            {view === 'editor' && <Editor stop={current} rows={rows} pasted={pasted} nameOf={nameOf} pair={active_pair} answers={answers} onAnswer={onAnswer} onClearAnswer={onClearAnswer}
                item_names={item_names} mined_item_names={mined_item_names} session={session} onFocusLane={setFocusedLane}
                back={session.back ? () => go(session.back!) : null} back_to_review={back_to_review}
                onGo={stop => go(() => session.goTo(stop))} next_waits={current_open} />}
            {view === 'review' && <>
                <SubjectHeading text="Review all" back={null} />
                <ImportReviewPanel stops={stops} rows={rows} blocking_drafts={session.blocking_drafts} filter={navigation.current.filter}
                    onFilterChange={(filter: ReviewFilter) => session.update({ filter })} scroll={navigation.current.review_scroll}
                    onScrollChange={review_scroll => session.update({ review_scroll })} nameOf={nameOf} onEdit={stop => go(() => session.goTo(stop))}
                    onResume={session.first_open ? () => go(() => session.goTo(session.first_open!)) : null}
                    fixed={fixedBeltsOf(rows, session.source, lines)} narrow={narrow}
                    summaries={reviewSummariesOf({ pasted, itemLabel, filter_checks: settings_checks, scope_stop: picking || choosing_product ? scope_stop : null,
                        profile: profiles.find(entry => entry.id === profile_id)?.name ?? profile_id })} />
            </>}
            {/* mounted while hidden: an entry it holds (a bad setpoint rate) keeps Import off from any subject */}
            <Box hidden={view !== 'settings'}>
                <ImportSettingsPanel pasted={pasted} filter_edits={filter_edits} onFilterEdit={onFilterEdit} item_names={item_names} not_clocked={feed.not_clocked} left_out_drills={feed.left_out_drills}
                    heading={<SubjectHeading text={nothing_open && !session.back && !blocked ? 'Ready to import' : 'Import settings'} active={view === 'settings'}
                        back={session.back && current.kind === 'settings' ? () => go(session.back!) : null} />}>
                    {change_scope}
                    <DefaultsList rows={rows} stops={stops} nameOf={nameOf} onEdit={stop => go(() => session.goTo(stop))} />
                    {settings}
                </ImportSettingsPanel>
            </Box>
            {view !== 'scope' && current.kind !== 'settings' && change_scope}
            {footer === undefined && <Box sx={{ display: 'flex', gap: 1 }}>{footer_buttons}</Box>}
        </Box>
        {footer && createPortal(footer_buttons, footer)}
    </Box>;
}

/**
 * The last part of the confirm dialog of a pasted blueprint: the notes, each beside the entity it is about. A note the
 * dialog already gives as a cause at its top is not said again here.
 */
export function BlueprintNotes({ pasted, copies = 1, shown_as_causes, collapsed = false }: {
    pasted: BlueprintNoteValues & Parameters<typeof lineUnderHand>[0] & { entities: readonly ImportEntity[]; notes: readonly ImportNote[] };
    copies?: number;
    shown_as_causes?: ReadonlySet<ImportNote>;
    /** Only the count at first, then the notes grouped by kind, a page at a time: a paste with thousands opens at once */
    collapsed?: boolean;
}) {
    const [open, setOpen] = useState(!collapsed);
    const [pages, setPages] = useState(1);
    const entity_of = entitiesByNumber(pasted.entities);
    const lane_ends_shown = new Set<string>();
    const notes = pasted.notes.flatMap(note => {
        const entity = entity_of.get(note.entity_number);
        if (note.code === GROUPED_NOTE || shown_as_causes?.has(note) || (note.code === 'circuit:filters' && entity?.circuit_filters !== undefined)) return [];
        const text = noteText(note, { pasted, copies, row: entity?.row, entity_number: note.entity_number });
        if (text === '') return [];
        if (note.code === 'unread:lane-end') {
            // Two physical lanes without an editor lane number can give the same note for the belt.
            const key = `${note.entity_number}|${text}`;
            if (lane_ends_shown.has(key)) return [];
            lane_ends_shown.add(key);
        }
        const inserter = note.code === 'unread:inserter-ends' ? pasted.inserters.find(({ id }) => entity?.row?.list === 'inserters' && id === entity.row.id) : undefined;
        return [{ note, text, names: inserter === undefined ? [] : namesOfEnds(inserter, pasted.chests, (slot, row) => {
            const entity_number = toEntityNumber(pasted, row);
            return lineUnderHand(pasted, note.entity_number, slot) ?? (entity_number === null ? null : { entity_number });
        }) }];
    });
    if (notes.length === 0) return null;
    const line = ({ note, text, names }: (typeof notes)[number], index: number) => <NoteLine key={`${index}|${note.entity_number}|${note.code}|${note.lane ?? ''}|${note.field ?? ''}`} note={note} text={text} names={names}
        entity={note.subject_name === undefined ? entity_of.get(note.entity_number) : { entity_number: note.entity_number, name: note.subject_name }} />;
    if (!collapsed) return <Alert severity="info" icon={false} role="region" aria-label={NOTES_HEADING}>
        <Typography variant="subtitle2">{NOTES_HEADING}</Typography>
        <Box component="ul" sx={{ pl: 2.5, my: 0 }}>{notes.map(line)}</Box>
    </Alert>;
    // grouped by kind, in the order each kind first comes; a page at a time
    const kinds = [...new Set(notes.map(({ note }) => note.code.split(':')[0]))];
    const ordered = kinds.flatMap(kind => notes.filter(({ note }) => note.code.split(':')[0] === kind));
    const visible = open ? ordered.slice(0, pages * NOTES_PAGE) : [];
    const groups = kinds.map(kind => ({ kind, all: ordered.filter(({ note }) => note.code.split(':')[0] === kind).length, notes: visible.filter(({ note }) => note.code.split(':')[0] === kind) }))
        .filter(group => group.notes.length > 0);
    return <Alert severity="info" icon={false} role="region" aria-label={NOTES_HEADING}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Typography variant="subtitle2">{NOTES_HEADING}: {notes.length}</Typography>
            <Button size="small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide notes' : `Show ${notes.length === 1 ? 'the note' : `${notes.length} notes`}`}</Button>
        </Box>
        {groups.map(group => <Box key={group.kind} component="section" aria-label={`${group.kind} notes`}>
            <Typography variant="caption" color="text.secondary">{sentenceStart(group.kind.replace(/-/g, ' '))} ({group.all})</Typography>
            <Box component="ul" sx={{ pl: 2.5, my: 0 }}>{group.notes.map(line)}</Box>
        </Box>)}
        {open && visible.length < ordered.length && <Button size="small" onClick={() => setPages(pages + 1)}>
            Show {Math.min(NOTES_PAGE, ordered.length - visible.length)} more of {ordered.length - visible.length}
        </Button>}
    </Alert>;
}

function NoteLine({ note, text, names, entity }: { note: ImportNote; text: string; names: readonly NamedEntity[]; entity: ImportEntity | undefined }) {
    const { itemLabel } = useGameNames();
    const { duplicate } = note;
    if (duplicate !== undefined) {
        const { summary, dropped } = duplicateNoteText(note.entity_number, duplicate, itemLabel);
        return <Box component="li" data-note={note.code} sx={{ mb: 0.25 }}>
            <Typography variant="body2" component="span">{summary}</Typography>
            <Box component="ul" sx={{ pl: 2.5 }}>
                {dropped.map((line, index) => <Typography key={duplicate.dropped[index].order} variant="body2" component="li">{line}</Typography>)}
            </Box>
        </Box>;
    }
    const supply_omission = note.code === 'inserter-left-out:unused-supply' || note.code === 'inserter-left-out:splitter-supply';
    const name = supply_omission ? `Inserter ${note.entity_number} in the blueprint` : entityName(entity, itemLabel);
    // an entry the import does not read can have the number of one it reads
    const named = entity !== undefined && note.subject_name === undefined ? <PictureLink name={name} entity={{ entity_number: note.entity_number }} /> : name;
    const words = note.code === 'unread:copy-offset' ? sentenceStart(text) : <>{named}: <LinkedText text={text} names={names} /></>;
    return <Box component="li" data-note={note.code} sx={{ mb: 0.25 }}>
        <Typography variant="body2" component="span">
            {entity && <Box component="span" sx={{ verticalAlign: 'middle', mr: 0.5, display: 'inline-flex' }}>
                <WithQuality quality={entity.quality} size={18}><FactorioIcon name={entity.name} size={18} /></WithQuality></Box>}
            {words}
        </Typography>
        {note.please_check && <Chip size="small" label={PLEASE_CHECK} color="warning" variant="outlined" sx={{ ml: 1 }} />}
    </Box>;
}
