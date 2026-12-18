import { CraftingSpeedField, ProductivityField } from './MachineFields';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Alert, Box, Button, Checkbox, Chip, FormControlLabel, Typography } from '@mui/material';
import type { GroundInserter, ImportCutLane, ImportEntity, ImportInputs, ImportNote, ImportSpeed } from 'clock-generator/browser';
import { rateText, sameItem, type ItemRef, type SetpointRate } from 'clock-generator/light';
import { useGameNames } from '../hooks/useGameNames';
import { useImportSession } from '../hooks/useImportSession';
import { escapeIsAbove } from '../utils/escapeOrder';
import {
    duplicateNoteText, entitiesByNumber, entityName, GROUPED_NOTE, noteText, NOTES_HEADING, PLEASE_CHECK, productivityText, questionText,
    speedText, circuitEnableNote, type BlueprintNoteValues,
} from '../utils/blueprintPaste';
import { entityLabel, sentenceStart } from '../utils/entityLabel';
import { beltPair, type ReviewFilter, type SessionLayout, type SessionRow, type Stop } from '../utils/importSessionModel';
import type { UnitOutline } from '../utils/layoutRegions';
import { pictureOf } from '../utils/questionLayoutFeed';
import type { TargetValues } from '../utils/pasteTarget';
import type { PastedBlueprint } from '../worker/types';
import { FactorioIcon } from './FactorioIcon';
import { WithQuality } from './QualityBadge';
import { ItemPickerField } from './ItemPickerField';
import { MachineIcon } from './MachineIcon';
import { PartPicker, ProductPicker, type CutLaneAsk } from './PartPicker';
import { partTintsOf } from '../utils/partTints';
import { entityAtPicture, outlineToWhole, pictureKeyOf, toWholeRow } from '../utils/selectionIds';
import { LayoutView, type LayoutRouteMode } from './LayoutView';
import { SetpointRateField } from './SetpointRateField';
import { CopiesField } from './CopiesField';
import { copiesProblem } from '../utils/copiesProblem';
import { ResearchProfileSelect } from './ResearchProfileSelect';
import { ImportReviewPanel } from './ImportReviewPanel';
import { ImportSettingsButton, ImportSettingsPanel } from './ImportSettingsPanel';
import { circuitFilterRows, PART_WORDS } from './importPanelWords';
import { fixedBeltsOf, reviewSummariesOf, routeAnswersOf, SUBJECT_HEADING, useImportPicture } from './importPicture';
import { DefaultsList, Editor, FindBelt, ImportPictureArea, SubjectHeading } from './ImportPanelParts';
import { VISUALLY_HIDDEN } from '../utils/visuallyHidden';

/** A value of a machine the user typed over in the dialog, by the machine's entity number in the blueprint */
export type MachineOverrides = Readonly<Record<number, { crafting_speed?: number; productivity?: number }>>;

/** The heading of the subject below the picture: the dialog focuses it on open, and after a move it did not make itself */
export const SUBJECT_HEADING_ID = SUBJECT_HEADING;
const EDITOR_ID = 'import-editor';
/** The notes shown at a time once the user opens them */
const NOTES_PAGE = 50;
const NEXT_WAITS_ID = 'import-next-waits';

interface ProfileChoice {
    id: string;
    name: string;
    is_template: boolean;
}

interface BlueprintImportPanelProps {
    pasted: PastedBlueprint;
    profiles: readonly ProfileChoice[];
    profile_id: string;
    onProfileChange: (id: string) => void;
    answers: ImportInputs["answers"];
    onAnswer: (key: string, value: string | ItemRef | null) => void;
    /** Takes an answer away: the import's default or assumption applies again (Use default, a cleared supply) */
    onClearAnswer?: (key: string) => void;
    /** Set by the panel: opens the first open question or rate entry and moves the focus to it, for the footer's cause */
    first_blocker?: { current: (() => void) | null };
    /** Something other than a question keeps Import off (a setpoint to correct, a refusal): the settings are not Ready to import */
    blocked?: boolean;
    /** Takes away answers whose question no longer applies, so the next ask does not send them */
    onStaleAnswers?: (keys: readonly string[]) => void;
    filter_edits?: ImportInputs['inserterFilters'];
    onFilterEdit?: (entity: number, items: ItemRef[]) => void;
    item_names: readonly string[];
    /** What a drill can mine: the solid resources, offered to a question of what a drill mines */
    mined_item_names?: readonly string[];
    unit_outline?: UnitOutline | null;
    ground_inserters?: readonly GroundInserter[];
    /** Asks the import for a selection of unit keys (none: the whole paste); the picker is offered only where this is given */
    onSelectUnits?: (units: readonly number[]) => void;
    onSelectProduct?: (item: ItemRef | null) => void;
    requested_product?: ItemRef | null;
    product_scope?: readonly number[];
    /** The paste's text: rate entries belong to it */
    paste_key?: string;
    /** The dialog's rows for Import settings (Plan as, the setpoint, the lists, the notes) */
    settings?: ReactNode;
    /** Where Review all and Next go: the dialog's footer, between Cancel and Import. Absent: under the editor */
    footer?: HTMLElement | null;
    /** Where Find a belt goes when the dialog is wide; absent, it opens over the picture */
    narrow?: boolean;
    /** A short window (a phone held sideways, a big zoom, a keyboard): the picture folds to a strip */
    short?: boolean;
    /** The import is being asked again: what is shown is the last answer, and forward moves wait */
    checking?: boolean;
    onRateDraftsChange?: (count: number) => void;
    /** The setpoint's copies the import is asked with */
    copies?: number;
}

const HEADING_ARROW: Record<string, string> = { north: '↑', east: '→', south: '↓', west: '←' };


/**
 * The confirm dialog of a pasted blueprint, inside the dialog's frame: the research profile and Import settings in a bar,
 * the whole paste drawn across the width, and below it one subject at a time (the scope, a belt's two lanes, a drill,
 * Review all or Import settings). Nothing moves until the user presses Next or picks another place; Review all is optional.
 */
export function BlueprintImportPanel({ pasted, profiles, profile_id, onProfileChange, answers, onAnswer, onClearAnswer, onStaleAnswers, first_blocker, blocked = false, filter_edits, onFilterEdit, item_names, mined_item_names = [], unit_outline = null, ground_inserters,
    onSelectUnits, onSelectProduct, requested_product, product_scope, paste_key = '', settings, footer, narrow = false, short = false, checking = false, onRateDraftsChange, copies }: BlueprintImportPanelProps) {
    const { itemLabel } = useGameNames();
    const clearAnswer = onClearAnswer ?? ((key: string) => onAnswer(key, null));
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

    // a deliberate move puts the focus on the subject's heading and says where it went; an answer or a recheck moves nothing
    const moved = useRef(false);
    const go = (move: () => void) => { moved.current = true; move(); };
    const stop_id = JSON.stringify(current);
    useEffect(() => {
        if (!moved.current) return;
        moved.current = false;
        document.getElementById(SUBJECT_HEADING_ID)?.focus();
        const open = stops.filter(state => state.open).reduce((count, state) => count + state.keys.length, 0);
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
    const box = picking ? {
        onPreview: (ids: readonly number[] | null) => setPreview(ids === null ? null : unitsOfMachines(ids).length > 0 ? unitsOfMachines(ids) : null),
        onCommit: (ids: readonly number[]) => {
            const keys = unitsOfMachines(ids);
            // a box that holds no machine keeps the selection
            if (keys.length === 0) return;
            setBoxed(keys.join(','));
            if (!(section_units.length === keys.length && keys.every(key => section_units.includes(key)))) onSelectUnits?.(keys);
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
            if (part !== undefined && !(section_units.length === part.units.length && part.units.every(key => section_units.includes(key)))) onSelectUnits?.(part.units);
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
        onActivate: (subject, pick) => {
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
            if (JSON.stringify(stop) === stop_id) document.getElementById(SUBJECT_HEADING_ID)?.focus();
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
            <a href={`#${EDITOR_ID}`} onClick={event => { event.preventDefault(); document.getElementById(SUBJECT_HEADING_ID)?.focus(); }}>Skip to question</a>
            <a href="#import-find" onClick={event => { event.preventDefault(); setFindOpen(true); requestAnimationFrame(() => document.querySelector<HTMLElement>('#import-find input')?.focus()); }}>Find by name</a>
        </Box>
        <ImportPictureArea folded={map_folded} grows={!lower_grows} title={nameOf(current)} arrow={active_pair?.heading ? HEADING_ARROW[active_pair.heading] : undefined}
            onExpand={() => setMapOpen(open => !open)} expanded={map_open} short={short}
            find={find_open ? <FindBelt id="import-find" lines={lines} stops={stops} onPick={place => { openBelt(place); if (narrow) setFindOpen(false); }} onClose={() => setFindOpen(false)} /> : null}
            narrow={narrow}>
            {height => <LayoutView unit_outline={outline} part_tints={part_tints} box={box} taken={taken} machines={feed.machines} inserters={feed.inserters} belts={feed.belts}
                chests={feed.chests} drills={feed.drills} not_clocked={feed.not_clocked} ground_inserters={ground} orbits={null}
                selection={null} onSelectionChange={() => {}} height={height} route={route} />}
        </ImportPictureArea>
        <Box id={EDITOR_ID} sx={{ flex: lower_grows ? '1 1 0' : '0 1 auto', minHeight: 0, maxHeight: lower_grows ? undefined : '55%', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 1, pr: 0.5 }}>
            <Box ref={live} aria-live="polite" sx={VISUALLY_HIDDEN} />
            {view === 'scope' && <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                <SubjectHeading text="Section to clock" back={session.back ? () => go(session.back!) : null} />
                {picking && <PartPicker pasted={pasted} answers={answers} onAnswer={onAnswer} onClearAnswer={clearAnswer} onOpenLane={openLane} drafts={session.drafts} onSelect={onSelectUnits} counted={counted_units} product_scope={product_scope} />}
                {choosing_product && <ProductPicker pasted={pasted} answers={answers} onAnswer={onAnswer} onClearAnswer={clearAnswer} onOpenLane={openLane} drafts={session.drafts} onSelect={onSelectProduct} requested={requested_product ?? null} within_section={product_scope !== undefined} />}
                {session.first_open && <Box><Button size="small" variant="outlined" onClick={() => go(() => session.goTo(session.first_open!))}>Go to {nameOf(session.first_open)}</Button></Box>}
            </Box>}
            {view === 'editor' && <Editor stop={current} rows={rows} pasted={pasted} nameOf={nameOf} pair={active_pair} answers={answers} onAnswer={onAnswer} onClearAnswer={clearAnswer}
                item_names={item_names} mined_item_names={mined_item_names} session={session} narrow={narrow} onFocusLane={setFocusedLane}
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
                <ImportSettingsPanel pasted={pasted} filter_edits={filter_edits} onFilterEdit={onFilterEdit} item_names={item_names} not_clocked={feed.not_clocked}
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

interface BlueprintSetpointRowProps {
    setpoint: TargetValues;
    onSetpointChange: (setpoint: TargetValues) => void;
    item_names: readonly string[];
    checked: boolean;
    fluid?: boolean;
    /** A selected complete split always imports its setpoint. Editing a value first restores Whole build. */
    locked?: boolean;
    copies_locked?: boolean;
    fixed_item?: boolean;
    onToggle: () => void;
    /** The ids of the lines under the row that say where the setpoint comes from */
    described_by?: string;
    /** Which field holds an entry it does not pass on (a bad rate or count), so that Import says so; null when none */
    onDraftProblem?: (field: 'rate' | 'copies' | null) => void;
}

/**
 * The setpoint's rate in the paste dialog: the Setpoint panel's field (2, 2.5 or 16/7, the fraction kept exactly). What is
 * typed stays here until it is committed, so the paste is read again once per rate, not for each key. The field reads
 * the rate only: whether it is exact at the Copies of the build Import makes is the dialog's to say, of that build.
 */
function PasteRateField({ setpoint, fluid, onSetpointChange, onBad }: { setpoint: TargetValues; fluid: boolean; onSetpointChange: (setpoint: TargetValues) => void; onBad: (bad: boolean) => void }) {
    const id = useId();
    const held = rateText(setpoint.items_per_second);
    // the rate typed over the held one; it lapses when the held rate changes
    const [typed, setTyped] = useState<{ over: string; rate: SetpointRate } | null>(null);
    const shown = typed?.over === held ? typed.rate : setpoint.items_per_second;
    // a rate the field cannot read is 0: it stays in sight, is not passed on, and keeps Import off
    const bad = shown === 0;
    useEffect(() => onBad(bad), [bad, onBad]);
    return <Box sx={{ width: 150 }}>
        <SetpointRateField id={`paste-rate-${id}`} value={shown} capacity_problem={null} fluid={fluid}
            onChange={rate => setTyped({ over: held, rate })}
            onCommit={rate => { if (rate !== 0 && rateText(rate) !== held) onSetpointChange({ ...setpoint, items_per_second: rate }); }} />
    </Box>;
}

/** The setpoint's copies in the paste dialog: the Setpoint panel's field. A count is held here until it is committed, and only a valid one is passed on */
function PasteCopiesField({ setpoint, disabled = false, onSetpointChange, onBad }: { setpoint: TargetValues; disabled?: boolean; onSetpointChange: (setpoint: TargetValues) => void; onBad: (bad: boolean) => void }) {
    const id = useId();
    // the count typed over the held one; it lapses when the held count changes
    const [typed, setTyped] = useState<{ over: number; copies: number } | null>(null);
    const shown = typed?.over === setpoint.copies ? typed.copies : setpoint.copies;
    const bad = copiesProblem(shown) !== null;
    useEffect(() => onBad(bad), [bad, onBad]);
    return <CopiesField id={`paste-copies-${id}`} value={shown} sx={{ width: 110 }} disabled={disabled}
        onChange={copies => setTyped({ over: setpoint.copies, copies })}
        onCommit={copies => { if (copiesProblem(copies) === null && copies !== setpoint.copies) onSetpointChange({ ...setpoint, copies }); }} />;
}

/** The one setpoint row of the confirm dialog of a pasted blueprint: its checkbox and the item, rate and copies it would write, which can be typed over */
export function BlueprintSetpointRow({ setpoint, onSetpointChange, item_names, checked, fluid = false, locked = false, copies_locked = false, fixed_item = false, onToggle, described_by, onDraftProblem }: BlueprintSetpointRowProps) {
    const [bad, setBad] = useState({ rate: false, copies: false });
    const badRate = useCallback((rate: boolean) => setBad(current => current.rate === rate ? current : { ...current, rate }), []);
    const badCopies = useCallback((copies: boolean) => setBad(current => current.copies === copies ? current : { ...current, copies }), []);
    const draft = bad.rate ? 'rate' : bad.copies ? 'copies' : null;
    useEffect(() => { onDraftProblem?.(draft); }, [draft, onDraftProblem]);
    // the row gone (another paste, the dialog closed), nothing it held stops an import
    useEffect(() => () => onDraftProblem?.(null), [onDraftProblem]);
    return <Box role="group" aria-label="Setpoint" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
        <FormControlLabel control={<Checkbox checked={checked && setpoint.item !== null} onChange={onToggle} disabled={setpoint.item === null || locked}
            slotProps={{ input: { 'aria-describedby': described_by } }} />} label="Setpoint" sx={{ mr: 0 }} />
        {!fixed_item && <ItemPickerField label="Setpoint item" input_aria_label="Setpoint item" value={setpoint.item} options={item_names} allow_fluids
            onChange={item => onSetpointChange({ ...setpoint, item })}
            sx={{ flex: '1 1 300px', width: 'auto', minWidth: 200, maxWidth: 320 }} />}
        <PasteRateField setpoint={setpoint} fluid={fluid} onSetpointChange={onSetpointChange} onBad={badRate} />
        <PasteCopiesField setpoint={setpoint} disabled={copies_locked} onSetpointChange={onSetpointChange} onBad={badCopies} />
    </Box>;
}

interface BlueprintMachineValuesProps {
    pasted: PastedBlueprint;
    /** The machines as they will be imported, with the values typed over */
    machines: PastedBlueprint['machines'];
    /** A unit plan's machines: the pasted machine each listed one keeps, by the listed machine's id after import. The rows are then numbered as imported */
    kept?: ReadonlyMap<number, number>;
    onOverride: (entity_number: number, field: 'crafting_speed' | 'productivity', value: number) => void;
}

/** Under the Machines row: each machine's speed and productivity with what they are made of, and the fields to type over them */
export function BlueprintMachineValues({ pasted, machines, kept, onOverride }: BlueprintMachineValuesProps) {
    // what each row reads of the paste, worked out once per paste
    const number_of = useMemo(() => new Map(pasted.entities.flatMap(entity => entity.row ? [[`${entity.row.list}:${entity.row.id}`, entity.entity_number] as const] : [])), [pasted]);
    const speed_of = useMemo(() => new Map(pasted.speeds.map(row => [`${row.list}:${row.id}`, row])), [pasted]);
    // a machine is labelled by its whole paste's id, the number the picture and the unit boxes use; a selection renumbers the cut's rows
    const whole_id_of = useMemo(() => new Map(pasted.entities.flatMap(entity => entity.row?.list === 'machines' ? [[entity.row.id, toWholeRow(pasted, entity.row)?.id ?? entity.row.id] as const] : [])), [pasted]);
    const checked = useMemo(() => new Set(pasted.notes.flatMap(note => note.please_check && note.code.startsWith('speeds') ? [note.entity_number] : [])), [pasted]);
    // the rows get one function for the dialog's life, which calls the latest one the dialog gave: a row draws again only when its own values change
    const latest_override = useRef(onOverride);
    useLayoutEffect(() => { latest_override.current = onOverride; }, [onOverride]);
    const override = useCallback<MachineValuesRowProps['onOverride']>((number, field, value) => latest_override.current(number, field, value), []);
    if (machines.length === 0) return null;
    return <Box role="group" aria-label="Machine values" sx={{ display: 'flex', flexDirection: 'column', gap: 1, ml: 4, mt: 1 }}>
        {machines.map(machine => {
            // the row of the paste the machine comes from: its own, or the one the unit plan keeps
            const source = kept ? kept.get(machine.id) : machine.id;
            const number = source === undefined ? undefined : number_of.get(`machines:${source}`);
            return <MachineValuesRow key={machine.id} id={machine.id} prototype={machine.prototype} quality={machine.quality}
                speed={machine.crafting_speed} productivity={machine.productivity}
                row={source === undefined ? undefined : speed_of.get(`machines:${source}`)} check={number !== undefined && checked.has(number)}
                label={entityLabel('machine', kept ? machine.id : whole_id_of.get(machine.id) ?? machine.id)} number={number} onOverride={override} />;
        })}
    </Box>;
}

interface MachineValuesRowProps {
    id: number;
    prototype: string | undefined;
    quality: PastedBlueprint['machines'][number]['quality'];
    speed: number;
    productivity: number;
    /** What the speed and productivity are made of, from the paste */
    row: ImportSpeed | undefined;
    label: string;
    /** A note asks the user to check the machine's values */
    check: boolean;
    /** The machine's entity number in the blueprint; without one its values cannot be typed over */
    number: number | undefined;
    onOverride: BlueprintMachineValuesProps['onOverride'];
}

/** One machine's values and its fields; it gets only its own values, so that a change in another row or elsewhere in the dialog does not draw it */
const MachineValuesRow = memo(function MachineValuesRow({ id, prototype, quality, speed, productivity, row, label, check, number, onOverride }: MachineValuesRowProps) {
    return <Box data-machine-values={id} sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
        {prototype && <MachineIcon machine={{ prototype, quality }} size={20} />}
        <Typography variant="body2" sx={{ minWidth: 90 }}>{label}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ flex: '1 1 320px' }}>
            {speedText(speed, row)}; {productivityText(productivity, row)}
            {check && <Chip size="small" label={PLEASE_CHECK} color="warning" variant="outlined" sx={{ ml: 1 }} />}
        </Typography>
        {number !== undefined && <>
            <CraftingSpeedField label="Speed" imported sx={{ width: 120 }} value={speed} input_aria_label={`Speed, ${label}`}
                onValueCommitted={(value: number | null) => { if (value !== null && value > 0) onOverride(number, 'crafting_speed', value); }} />
            <ProductivityField label="Productivity %" sx={{ width: 140 }} value={productivity} input_aria_label={`Productivity, ${label}`}
                onValueCommitted={(value: number | null) => { if (value !== null && value >= 0) onOverride(number, 'productivity', value); }} />
        </>}
    </Box>;
});

/**
 * The last part of the confirm dialog of a pasted blueprint: the notes, each beside the entity it is about. A note the
 * dialog already gives as a cause at its top is not said again here.
 */
export function BlueprintNotes({ pasted, copies = 1, shown_as_causes, collapsed = false }: {
    pasted: BlueprintNoteValues & { entities: readonly ImportEntity[]; notes: readonly ImportNote[] };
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
        return [{ note, text }];
    });
    if (notes.length === 0) return null;
    // the inserters whose circuit condition was dropped get one line, where the first of their notes stands
    const enables = notes.flatMap(({ note }) => note.code === 'circuit:enable' ? [note] : []);
    const enabled = new Set(enables.map(note => note.entity_number)).size;
    const shown = notes.filter(({ note }) => note.code !== 'circuit:enable' || note === enables[0]);
    // its icon is the inserters' own where they all share a type and quality, else a plain inserter
    const enable_entities = enables.map(note => entity_of.get(note.entity_number));
    const first = enable_entities[0];
    const same_kind = first !== undefined && enable_entities.every(e => e?.name === first.name && e?.quality === first.quality);
    const enable_icon: ImportEntity | undefined = enables.length === 0 ? undefined
        : same_kind ? first : { entity_number: enables[0].entity_number, name: 'inserter' };
    const line = ({ note, text }: (typeof shown)[number], index: number) => <NoteLine key={`${index}|${note.entity_number}|${note.code}|${note.lane ?? ''}|${note.field ?? ''}`} note={note} text={text} enabled={enabled}
        entity={note.code === 'circuit:enable' ? enable_icon : note.subject_name === undefined ? entity_of.get(note.entity_number) : { entity_number: note.entity_number, name: note.subject_name }} />;
    if (!collapsed) return <Alert severity="info" icon={false} role="region" aria-label={NOTES_HEADING}>
        <Typography variant="subtitle2">{NOTES_HEADING}</Typography>
        <Box component="ul" sx={{ pl: 2.5, my: 0 }}>{shown.map(line)}</Box>
    </Alert>;
    // grouped by kind, in the order each kind first comes; a page at a time
    const kinds = [...new Set(shown.map(({ note }) => note.code.split(':')[0]))];
    const ordered = kinds.flatMap(kind => shown.filter(({ note }) => note.code.split(':')[0] === kind));
    const visible = open ? ordered.slice(0, pages * NOTES_PAGE) : [];
    const groups = kinds.map(kind => ({ kind, all: ordered.filter(({ note }) => note.code.split(':')[0] === kind).length, notes: visible.filter(({ note }) => note.code.split(':')[0] === kind) }))
        .filter(group => group.notes.length > 0);
    return <Alert severity="info" icon={false} role="region" aria-label={NOTES_HEADING}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Typography variant="subtitle2">{NOTES_HEADING}: {shown.length}</Typography>
            <Button size="small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide notes' : `Show ${shown.length === 1 ? 'the note' : `${shown.length} notes`}`}</Button>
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

/** `enabled`: how many inserters the one circuit-condition line stands for */
function NoteLine({ note, text, entity, enabled }: { note: ImportNote; text: string; entity: ImportEntity | undefined; enabled: number }) {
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
    const words = note.code === 'circuit:enable' ? circuitEnableNote(enabled)
        : note.code === 'unread:copy-offset' ? sentenceStart(text) : `${name}: ${text}`;
    return <Box component="li" data-note={note.code} sx={{ mb: 0.25 }}>
        <Typography variant="body2" component="span">
            {entity && <Box component="span" sx={{ verticalAlign: 'middle', mr: 0.5, display: 'inline-flex' }}>
                <WithQuality quality={entity.quality} size={18}><FactorioIcon name={entity.name} size={18} /></WithQuality></Box>}
            {words}
        </Typography>
        {note.please_check && <Chip size="small" label={PLEASE_CHECK} color="warning" variant="outlined" sx={{ ml: 1 }} />}
    </Box>;
}
