import { CraftingSpeedField, ProductivityField } from './MachineFields';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Checkbox, Chip, FormControl, FormControlLabel, FormLabel, Typography } from '@mui/material';
import type { GroundInserter, ImportEntity, ImportInputs, ImportNote, ImportQuestion, ImportSpeed } from 'clock-generator/browser';
import { isItemRef, OUTPUT_END_ANSWERS, rateText, sameItem, type ItemRef, type OutputEndAnswer, type SetpointRate } from 'clock-generator/light';
import { GameName } from './GameName';
import { useGameNames } from '../hooks/useGameNames';
import {
    ANOTHER_ITEM, ANSWERED, duplicateNoteText, entitiesByNumber, entityName, FOUND_IN_BLUEPRINT, GROUPED_NOTE, leftOutRows, noteText, NOTES_HEADING, notReadText, numbersUsedText, OUTPUT_END_ANSWER_TEXT, outsideFeedText, PICK_AN_ITEM, PLEASE_CHECK, productivityText, questionText,
    readText, SHARING_ANSWER_TEXT, speedText, circuitEnableNote, circuitFilterCheck, circuitFilterLabel, laneFeedConflictText, POSSIBLE_ITEMS, SUGGESTED_FUEL, type BlueprintNoteValues,
} from '../utils/blueprintPaste';
import { entityLabel, sentenceStart } from '../utils/entityLabel';
import { removeFilterSlot, setFilterSlot } from '../utils/inserterFilters';
import type { LaneEditor } from '../utils/layoutLanes';
import type { UnitOutline } from '../utils/layoutRegions';
import { inferredLaneDefault, pictureOf, questionLanes, questionLayoutFeed } from '../utils/questionLayoutFeed';
import type { TargetValues } from '../utils/pasteTarget';
import type { PastedBlueprint } from '../worker/types';
import { FactorioIcon } from './FactorioIcon';
import { FilterSlotSelector } from './FilterSlotSelector';
import { WithQuality } from './QualityBadge';
import { ItemPickerField, ItemPickerSuggestions } from './ItemPickerField';
import { MachineIcon } from './MachineIcon';
import { PartPicker, ProductPicker } from './PartPicker';
import { partTintsOf } from '../utils/partTints';
import { entityAtPicture, outlineToWhole, pictureKeyOf, toWholeRow } from '../utils/selectionIds';
import { LayoutView } from './LayoutView';
import { ConfirmationChoiceField, LaneRateField, LaneSharingField } from './LaneFactFields';
import { MINED_NO_QUALITY } from '../utils/minedItems';
import { SetpointRateField } from './SetpointRateField';
import { CopiesField } from './CopiesField';
import { copiesProblem } from '../utils/copiesProblem';
import { ResearchProfileSelect } from './ResearchProfileSelect';

/** A value of a machine the user typed over in the dialog, by the machine's entity number in the blueprint */
export type MachineOverrides = Readonly<Record<number, { crafting_speed?: number; productivity?: number }>>;

interface ProfileChoice {
    id: string;
    name: string;
    isTemplate: boolean;
}

interface BlueprintImportPanelProps {
    pasted: PastedBlueprint;
    profiles: readonly ProfileChoice[];
    profileId: string;
    onProfileChange: (id: string) => void;
    answers: ImportInputs["answers"];
    onAnswer: (key: string, value: string | ItemRef | null) => void;
    filterEdits?: ImportInputs['inserterFilters'];
    onFilterEdit?: (entity: number, items: ItemRef[]) => void;
    itemNames: readonly string[];
    /** What a drill can mine: the solid resources, offered to a question of what a drill mines */
    minedItemNames?: readonly string[];
    unitOutline?: UnitOutline | null;
    showLayout?: boolean;
    groundInserters?: readonly GroundInserter[];
    /** Asks the import for a selection of unit keys (none: the whole paste); the picker is offered only where this is given */
    onSelectUnits?: (units: readonly number[]) => void;
    onSelectProduct?: (item: ItemRef | null) => void;
    requestedProduct?: ItemRef | null;
    productScope?: readonly number[];
}

const entitiesOf = (pasted: PastedBlueprint) => entitiesByNumber(pasted.entities);

/** What the layout has selected: a belt or a drill, by the number its question calls it by */
type Selected = { kind: 'belt' | 'drill'; id: number };

const kindOfSelection = (question: ImportQuestion): Selected['kind'] => question.kind === 'drill-ore' ? 'drill' : 'belt';
const NO_ROWS: ReadonlyMap<string, ImportQuestion> = new Map();
const QUESTION_ORDER: readonly ImportQuestion['kind'][] = ['drill-ore', 'lane-item', 'lane-export', 'lane-sharing', 'output-end'];
/** The kinds of question that ask about one lane of a belt, and keep their row once answered */
const isLaneQuestion = (question: ImportQuestion) => question.kind === 'lane-item' || question.kind === 'lane-export';
/** Questions that stay visible once answered so the user can change their mind */
const keepsAnsweredRow = (question: ImportQuestion) => isLaneQuestion(question) || question.default_answer !== undefined;
const OUTPUT_END_OPTIONS: readonly { value: OutputEndAnswer; label: string }[] = OUTPUT_END_ANSWERS.map(value => ({ value, label: OUTPUT_END_ANSWER_TEXT[value] }));

/**
 * The top of the confirm dialog of a pasted blueprint: the research profile and the numbers it gives, what the blueprint
 * holds that is read and what is not, the layout of the build once a question has been asked, and a row for each open
 * question. A lane question that is answered keeps its row, marked, while the panel is shown. The rows under it (the
 * setpoint, each category with its machine values, and the notes) are the dialog's own, in the order of the dialog.
 */
export function BlueprintImportPanel({ pasted, profiles, profileId, onProfileChange, answers, onAnswer, filterEdits, onFilterEdit, itemNames, minedItemNames = [], unitOutline = null, showLayout = false, groundInserters,
    onSelectUnits, onSelectProduct, requestedProduct, productScope }: BlueprintImportPanelProps) {
    const { itemLabel } = useGameNames();
    const entityOf = entitiesOf(pasted);
    const notReadNames = new Set(pasted.notes.filter(note => note.code === GROUPED_NOTE).map(note => entityOf.get(note.entity_number)?.name).filter(name => name !== undefined));
    const notRead = notReadText(pasted.ignored, itemLabel, leftOutRows(pasted.notes, pasted.entities));
    const inserterRowOf = new Map(pasted.layout.inserter_lines.map(row => [row.entity_number, row.id]));
    const filterRows = [...entityOf.values()].flatMap(({ entity_number, circuit_filters }) => circuit_filters === undefined ? [] : [{
        entity: entity_number, row: inserterRowOf.get(entity_number) ?? entity_number,
        items: [...(filterEdits?.[entity_number] ?? circuit_filters)],
    }]);
    const filterItems = filterRows.length > 0 ? [...itemNames] : [];

    // every question asked while the panel is shown: the import drops an answered one, and its row and its candidates stay
    // the rows belong to the selection they were asked under and come back with it: the rows of each selection are kept apart
    const sectionUnits = productScope ?? pasted.selection?.units ?? [];
    const scopeKey = sectionUnits.join(',');
    const selectionKey = JSON.stringify([scopeKey, pasted.selection?.product]);
    const [seenBy, setSeenBy] = useState<ReadonlyMap<string, ReadonlyMap<string, ImportQuestion>>>(new Map());
    const seen = seenBy.get(selectionKey) ?? NO_ROWS;
    const shown = pasted.questions.every(question => seen.get(question.key) === question) ? seen : new Map([...seen, ...pasted.questions.map(question => [question.key, question] as const)]);
    if (shown !== seen) setSeenBy(new Map(seenBy).set(selectionKey, shown));
    const asked = new Set(pasted.questions.map(question => question.key));
    // the picture is the whole paste at every selection, so the extent of the view stays still across picks
    const picture = pictureOf(pasted);
    const defaultItemOf = (question: ImportQuestion) => inferredLaneDefault(picture, question, answers);
    const rows = [...shown.values()].filter(question => asked.has(question.key) || (keepsAnsweredRow(question) && answers[question.key] !== undefined) || defaultItemOf(question) !== null)
        .sort((a, b) => QUESTION_ORDER.indexOf(a.kind) - QUESTION_ORDER.indexOf(b.kind) || a.subject.entity_number - b.subject.entity_number || (a.subject.lane ?? 0) - (b.subject.lane ?? 0));

    // the selection is the layout's; a row marks the belt or drill it is about, and the lane for a lane question
    const [selection, setSelection] = useState<Selected | null>(null);
    const [lane, setLane] = useState<number | null>(null);
    const placeOf = (question: ImportQuestion) => {
        if (question.kind === 'drill-ore') return pasted.layout.drills.find(drill => drill.entity_number === question.subject.entity_number)?.place;
        if (question.kind === 'output-end') {
            const first = pasted.layout.output_lines.find(line => line.pieces.includes(question.subject.entity_number))?.first ?? question.subject.entity_number;
            return pasted.layout.lines.find(line => line.first === first)?.place;
        }
        return pasted.layout.lines.find(line => line.first === question.subject.entity_number)?.place;
    };
    const select = (question: ImportQuestion) => {
        const id = placeOf(question);
        if (id === undefined) return;
        setSelection({ kind: kindOfSelection(question), id });
        setLane(isLaneQuestion(question) ? question.subject.lane ?? null : null);
    };
    const marked = (question: ImportQuestion) => selection !== null && selection.kind === kindOfSelection(question) && placeOf(question) === selection.id
        && (lane === null || !isLaneQuestion(question) || question.subject.lane === lane);

    const feed = questionLayoutFeed(picture);
    // The engine names config ids; this question layout draws each belt line, drill and entity by its own number.
    const outline = unitOutline === null ? null : outlineToWhole(pasted, unitOutline);
    const picking = onSelectUnits !== undefined && pasted.parts.length >= 2;
    const choosingProduct = onSelectProduct !== undefined;
    const partTints = picking || choosingProduct ? partTintsOf(pasted, picking ? undefined : requestedProduct) : null;
    // the box: the units that hold a machine in it are taken whole; the count is of the machines of those units, not of what the box touched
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
            const taken = sectionUnits;
            if (!(taken.length === keys.length && keys.every(key => taken.includes(key)))) onSelectUnits?.(keys);
        },
    } : undefined;
    const countedUnits = preview ?? (boxed !== null && boxed === scopeKey ? sectionUnits : null);
    const shownUnits = choosingProduct && !sameItem(pasted.selection?.product, requestedProduct) ? productScope : pasted.selection?.units;
    const takenUnits = preview ?? shownUnits ?? [];
    const taken = (picking || choosingProduct) && takenUnits.length > 0 ? new Map(pasted.units.filter(unit => takenUnits.includes(unit.key)).flatMap(unit =>
        [...unit.machines, ...unit.chests, ...unit.drills, ...unit.inserters].flatMap(number => { const key = pictureKeyOf(picture, number); return key === null ? [] : [[key, unit.key] as const]; }))) : null;
    // a click on a machine, inserter, chest or drill of a part picks that part; a part already picked is kept
    const pickPartOf = (kind: string, id: number) => {
        const number = entityAtPicture(picture, kind, id);
        const unit = number === null ? undefined : pasted.units.find(candidate => [...candidate.machines, ...candidate.drills, ...candidate.chests, ...candidate.inserters].includes(number));
        if (choosingProduct && !picking) {
            const choices = pasted.products?.filter(choice => unit !== undefined && choice.units.includes(unit.key) && choice.unavailable === undefined);
            if (choices?.length === 1 && !sameItem(choices[0].item, requestedProduct)) onSelectProduct(choices[0].item);
            return;
        }
        const part = unit === undefined ? undefined : pasted.parts.find(candidate => candidate.key === unit.part);
        if (part !== undefined && !(sectionUnits.length === part.units.length && part.units.every(key => sectionUnits.includes(key)))) onSelectUnits?.(part.units);
    };
    const lanes = questionLanes({ ...picture, questions: pasted.questions }, shown, answers);
    const laneEditor: LaneEditor = {
        belts: lanes.belts, itemNames, markedLane: selection?.kind === 'belt' ? lane : null,
        onEdit: (beltId, laneId, item) => { const target = lanes.keyOf(beltId, laneId); if (target !== null) onAnswer(target.key, item); },
        onRate: (beltId, laneId, value) => { const target = lanes.rateKeyOf(beltId, laneId); if (target !== null) onAnswer(target.key, String(value)); },
    };

    return <Box data-blueprint-import="" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mb: 1 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
            <Box sx={{ minWidth: 220 }}><ResearchProfileSelect entries={profiles} value={profileId} onChange={onProfileChange} label="Research profile" /></Box>
            <Typography variant="body2" color="text.secondary">Numbers used: {numbersUsedText(pasted.research.bonuses)}</Typography>
        </Box>
        <Typography variant="body2">
            {readText(pasted.read)}{notRead && ` ${notRead}`}
            {notReadNames.size > 0 && ` The site has no data for ${[...notReadNames].map(name => itemLabel(name)).join(', ')}.`}
        </Typography>

        {(shown.size > 0 || showLayout || picking || choosingProduct || feed.notClocked.length > 0 || (groundInserters?.length ?? 0) > 0) && <LayoutView unitOutline={outline} partTints={partTints} box={box} taken={taken} machines={feed.machines} inserters={feed.inserters} belts={feed.belts} chests={feed.chests} drills={feed.drills} notClocked={feed.notClocked} groundInserters={groundInserters} orbits={null}
            selection={selection} onSelectionChange={next => {
                if ((picking || choosingProduct) && next !== null && next.kind !== 'belt') pickPartOf(next.kind, next.id);
                setSelection(next === null ? null : next.kind === 'belt' || next.kind === 'drill' ? { kind: next.kind, id: next.id } : null); setLane(null);
            }}
            height={400} laneEditor={laneEditor} />}
        {picking && <PartPicker pasted={pasted} answers={answers} onAnswer={onAnswer} onSelect={onSelectUnits} counted={countedUnits} productScope={productScope} />}
        {choosingProduct && <ProductPicker pasted={pasted} answers={answers} onAnswer={onAnswer} onSelect={onSelectProduct} requested={requestedProduct ?? null} withinSection={productScope !== undefined} />}
        {rows.length > 0 && <Box role="group" aria-label="Questions" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            {rows.map(question => <QuestionRow key={question.key} question={question} entity={entityOf.get(question.subject.entity_number)}
                answer={answers[question.key]} defaultAnswer={defaultItemOf(question) ?? question.default_answer} onAnswer={value => onAnswer(question.key, value)} itemNames={question.kind === 'drill-ore' ? minedItemNames : itemNames}
                marked={marked(question)} open={asked.has(question.key)}
                answered={keepsAnsweredRow(question) && answers[question.key] !== undefined} onSelect={() => select(question)} />)}
        </Box>}
        {onFilterEdit && filterRows.map(({ entity, row, items }) => <Box key={entity} role="group" aria-label={circuitFilterLabel(row)}>
            <Typography variant="subtitle2">{circuitFilterLabel(row)}</Typography>
            <Typography variant="body2">
                {circuitFilterCheck(row)} <Chip size="small" label={PLEASE_CHECK} color="warning" variant="outlined" />
            </Typography>
            <FilterSlotSelector filters={items} itemNames={filterItems}
                onFilterChange={(slot, item) => onFilterEdit(entity, setFilterSlot(items, [], slot, item).filters ?? [])}
                onRemoveFilter={slot => onFilterEdit(entity, removeFilterSlot(items, [], slot).filters ?? [])} />
        </Box>)}
    </Box>;
}

interface BlueprintSetpointRowProps {
    setpoint: TargetValues;
    onSetpointChange: (setpoint: TargetValues) => void;
    itemNames: readonly string[];
    checked: boolean;
    fluid?: boolean;
    /** A selected complete split always imports its setpoint. Editing a value first restores Whole build. */
    locked?: boolean;
    copiesLocked?: boolean;
    fixedItem?: boolean;
    onToggle: () => void;
    /** The ids of the lines under the row that say where the setpoint comes from */
    describedBy?: string;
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
export function BlueprintSetpointRow({ setpoint, onSetpointChange, itemNames, checked, fluid = false, locked = false, copiesLocked = false, fixedItem = false, onToggle, describedBy, onDraftProblem }: BlueprintSetpointRowProps) {
    const [bad, setBad] = useState({ rate: false, copies: false });
    const badRate = useCallback((rate: boolean) => setBad(current => current.rate === rate ? current : { ...current, rate }), []);
    const badCopies = useCallback((copies: boolean) => setBad(current => current.copies === copies ? current : { ...current, copies }), []);
    const draft = bad.rate ? 'rate' : bad.copies ? 'copies' : null;
    useEffect(() => { onDraftProblem?.(draft); }, [draft, onDraftProblem]);
    // the row gone (another paste, the dialog closed), nothing it held stops an import
    useEffect(() => () => onDraftProblem?.(null), [onDraftProblem]);
    return <Box role="group" aria-label="Setpoint" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
        <FormControlLabel control={<Checkbox checked={checked && setpoint.item !== null} onChange={onToggle} disabled={setpoint.item === null || locked}
            slotProps={{ input: { 'aria-describedby': describedBy } }} />} label="Setpoint" sx={{ mr: 0 }} />
        {!fixedItem && <ItemPickerField label="Setpoint item" inputAriaLabel="Setpoint item" value={setpoint.item} options={itemNames} allowFluids
            onChange={item => onSetpointChange({ ...setpoint, item })}
            sx={{ flex: '1 1 300px', width: 'auto', minWidth: 200, maxWidth: 320 }} />}
        <PasteRateField setpoint={setpoint} fluid={fluid} onSetpointChange={onSetpointChange} onBad={badRate} />
        <PasteCopiesField setpoint={setpoint} disabled={copiesLocked} onSetpointChange={onSetpointChange} onBad={badCopies} />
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
    const numberOf = useMemo(() => new Map(pasted.entities.flatMap(entity => entity.row ? [[`${entity.row.list}:${entity.row.id}`, entity.entity_number] as const] : [])), [pasted]);
    const speedOf = useMemo(() => new Map(pasted.speeds.map(row => [`${row.list}:${row.id}`, row])), [pasted]);
    // a machine is labelled by its whole paste's id, the number the picture and the unit boxes use; a selection renumbers the cut's rows
    const wholeIdOf = useMemo(() => new Map(pasted.entities.flatMap(entity => entity.row?.list === 'machines' ? [[entity.row.id, toWholeRow(pasted, entity.row)?.id ?? entity.row.id] as const] : [])), [pasted]);
    const checked = useMemo(() => new Set(pasted.notes.flatMap(note => note.please_check && note.code.startsWith('speeds') ? [note.entity_number] : [])), [pasted]);
    // the rows get one function for the dialog's life, which calls the latest one the dialog gave: a row draws again only when its own values change
    const latestOverride = useRef(onOverride);
    useLayoutEffect(() => { latestOverride.current = onOverride; }, [onOverride]);
    const override = useCallback<MachineValuesRowProps['onOverride']>((number, field, value) => latestOverride.current(number, field, value), []);
    if (machines.length === 0) return null;
    return <Box role="group" aria-label="Machine values" sx={{ display: 'flex', flexDirection: 'column', gap: 1, ml: 4, mt: 1 }}>
        {machines.map(machine => {
            // the row of the paste the machine comes from: its own, or the one the unit plan keeps
            const source = kept ? kept.get(machine.id) : machine.id;
            const number = source === undefined ? undefined : numberOf.get(`machines:${source}`);
            return <MachineValuesRow key={machine.id} id={machine.id} prototype={machine.prototype} quality={machine.quality}
                speed={machine.crafting_speed} productivity={machine.productivity}
                row={source === undefined ? undefined : speedOf.get(`machines:${source}`)} check={number !== undefined && checked.has(number)}
                label={entityLabel('machine', kept ? machine.id : wholeIdOf.get(machine.id) ?? machine.id)} number={number} onOverride={override} />;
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
            <CraftingSpeedField label="Speed" imported sx={{ width: 120 }} value={speed} inputAriaLabel={`Speed, ${label}`}
                onValueCommitted={(value: number | null) => { if (value !== null && value > 0) onOverride(number, 'crafting_speed', value); }} />
            <ProductivityField label="Productivity %" sx={{ width: 140 }} value={productivity} inputAriaLabel={`Productivity, ${label}`}
                onValueCommitted={(value: number | null) => { if (value !== null && value >= 0) onOverride(number, 'productivity', value); }} />
        </>}
    </Box>;
});

/**
 * The last part of the confirm dialog of a pasted blueprint: the notes, each beside the entity it is about. A note the
 * dialog already gives as a cause at its top is not said again here.
 */
export function BlueprintNotes({ pasted, copies = 1, shownAsCauses }: {
    pasted: BlueprintNoteValues & { entities: readonly ImportEntity[]; notes: readonly ImportNote[] };
    copies?: number;
    shownAsCauses?: ReadonlySet<ImportNote>;
}) {
    const entityOf = entitiesByNumber(pasted.entities);
    const laneEndsShown = new Set<string>();
    const notes = pasted.notes.flatMap(note => {
        const entity = entityOf.get(note.entity_number);
        if (note.code === GROUPED_NOTE || shownAsCauses?.has(note) || (note.code === 'circuit:filters' && entity?.circuit_filters !== undefined)) return [];
        const text = noteText(note, { pasted, copies, row: entity?.row, entityNumber: note.entity_number });
        if (text === '') return [];
        if (note.code === 'unread:lane-end') {
            // Two physical lanes without an editor lane number can give the same note for the belt.
            const key = `${note.entity_number}|${text}`;
            if (laneEndsShown.has(key)) return [];
            laneEndsShown.add(key);
        }
        return [{ note, text }];
    });
    if (notes.length === 0) return null;
    // the inserters whose circuit condition was dropped get one line, where the first of their notes stands
    const enables = notes.flatMap(({ note }) => note.code === 'circuit:enable' ? [note] : []);
    const enabled = new Set(enables.map(note => note.entity_number)).size;
    const shown = notes.filter(({ note }) => note.code !== 'circuit:enable' || note === enables[0]);
    // its icon is the inserters' own where they all share a type and quality, else a plain inserter
    const enableEntities = enables.map(note => entityOf.get(note.entity_number));
    const first = enableEntities[0];
    const sameKind = first !== undefined && enableEntities.every(e => e?.name === first.name && e?.quality === first.quality);
    const enableIcon: ImportEntity | undefined = enables.length === 0 ? undefined
        : sameKind ? first : { entity_number: enables[0].entity_number, name: 'inserter' };
    return <Alert severity="info" icon={false} role="region" aria-label={NOTES_HEADING}>
        <Typography variant="subtitle2">{NOTES_HEADING}</Typography>
        <Box component="ul" sx={{ pl: 2.5, my: 0 }}>
            {shown.map(({ note, text }, index) => <NoteLine key={`${index}|${note.entity_number}|${note.code}|${note.lane ?? ''}|${note.field ?? ''}`} note={note} text={text} enabled={enabled}
                entity={note.code === 'circuit:enable' ? enableIcon : note.subject_name === undefined ? entityOf.get(note.entity_number) : { entity_number: note.entity_number, name: note.subject_name }} />)}
        </Box>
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
    const supplyOmission = note.code === 'inserter-left-out:unused-supply' || note.code === 'inserter-left-out:splitter-supply';
    const name = supplyOmission ? `Inserter ${note.entity_number} in the blueprint` : entityName(entity, itemLabel);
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

function QuestionRow({ question, entity, answer, defaultAnswer, onAnswer, itemNames, marked, open, answered, onSelect }: {
    question: ImportQuestion; entity: ImportEntity | undefined; answer: string | ItemRef | null | undefined; defaultAnswer?: string | ItemRef; onAnswer: (value: string | ItemRef) => void; itemNames: readonly string[];
    /** The row's belt or drill is selected on the layout (and, for a lane row, its lane) */
    marked: boolean; open: boolean; answered: boolean; onSelect: () => void;
}) {
    const { itemLabel } = useGameNames();
    const text = questionText(question, itemLabel);
    const outside = outsideFeedText(question);
    const conflict = open ? question.feed_conflict : undefined;
    const icon = entity && <FactorioIcon name={entity.name} size={20} />;
    const effectiveAnswer = answer !== undefined ? answer : defaultAnswer;
    // the row's own element carries what links it to the layout: a focus or a pointer on it selects its belt
    const link = { 'data-question': question.key, 'data-marked': marked ? '' : undefined, 'data-answered': answered && !conflict ? '' : undefined, onFocus: onSelect, onPointerEnter: onSelect };
    const markSx = { p: 0.5, borderRadius: 1, border: '2px solid', borderColor: marked ? 'secondary.main' : 'transparent' } as const;
    if (question.kind === 'lane-sharing') {
        const sharing = isItemRef(effectiveAnswer) ? undefined : effectiveAnswer;
        return <FormControl {...link} sx={markSx}>
            <FormLabel sx={{ display: 'flex', gap: 0.5, alignItems: 'center' }}>{icon}{text}</FormLabel>
            <LaneSharingField value={sharing === 'shared' || sharing === 'per_copy' ? sharing : undefined} ownerName={text}
                confirmation={SHARING_ANSWER_TEXT} onChange={value => { if (value !== undefined) onAnswer(value); }} />
        </FormControl>;
    }
    if (question.kind === 'output-end') {
        const endChoice = isItemRef(effectiveAnswer) ? undefined : OUTPUT_END_ANSWERS.find(candidate => candidate === effectiveAnswer);
        return <FormControl {...link} sx={markSx}>
            <FormLabel sx={{ display: 'flex', gap: 0.5, alignItems: 'center' }}>{icon}{text}</FormLabel>
            <ConfirmationChoiceField value={endChoice} options={OUTPUT_END_OPTIONS} ownerName={text} onChange={onAnswer} />
        </FormControl>;
    }
    if (question.kind === 'lane-export') {
        const typed = effectiveAnswer == null || isItemRef(effectiveAnswer) ? NaN : Number(effectiveAnswer);
        return <Box {...link} sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', ...markSx }}>
            {icon}
            <Typography variant="body2" sx={{ minWidth: 160 }}>{text}</Typography>
            <LaneRateField label="Items a second" mode="positive" sx={{ width: 150 }} inputAriaLabel={text}
                value={Number.isFinite(typed) && typed > 0 ? typed : undefined} onChange={value => onAnswer(String(value))} />
            {answered && <Typography variant="caption" color="text.secondary">{ANSWERED}</Typography>}
        </Box>;
    }
    const candidates = question.candidates.filter(isItemRef);
    const selected = isItemRef(effectiveAnswer) ? effectiveAnswer : null;
    return <Box {...link} sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', ...markSx }}>
        {icon}
        <Typography variant="body2" sx={{ minWidth: 160 }}>{outside ?? text}</Typography>
        <Box sx={{ display: 'flex', gap: 0.25 }}>
            <ItemPickerSuggestions options={candidates} value={selected} onChange={onAnswer} />
        </Box>
        {question.suggested_fuel !== undefined && <Typography variant="caption" color="text.secondary">
            {SUGGESTED_FUEL} · <GameName id={question.suggested_fuel} iconSize={16} />
        </Typography>}
        {/* the question is said once, on the row; the field's own name still says whose it is */}
        <ItemPickerField label={outside === undefined ? ANOTHER_ITEM : PICK_AN_ITEM} inputAriaLabel={text} value={selected} sx={{ width: 240, minWidth: 220 }}
            priority={{ label: question.reason === 'fuel' ? POSSIBLE_ITEMS : FOUND_IN_BLUEPRINT, items: candidates }}
            options={[...new Set([...candidates.map(item => item.name), ...itemNames])]} clearable={false} noQuality={question.kind === 'drill-ore' ? MINED_NO_QUALITY : undefined}
            onChange={value => { if (value !== null) onAnswer(value); }} />
        {answered && !conflict && <Typography variant="caption" color="text.secondary">{ANSWERED}</Typography>}
        {conflict && <Typography role="alert" variant="body2" color="error" sx={{ flexBasis: '100%' }}>
            {laneFeedConflictText(conflict, itemLabel)}
        </Typography>}
    </Box>;
}
