import { Box, Button, Checkbox, Chip, FormControlLabel, Radio, RadioGroup, Typography } from '@mui/material';
import { ActionLink } from '@/controls/ActionLink';
import { useId } from 'react';
import { formatNumberText } from '@/utils/numberText';
import type { ImportCutLane, ImportInputs, ImportPart, ImportUnit } from 'clock-generator/browser';
import { isItemRef, RecipeSet, sameItem, type ItemRef } from 'clock-generator/light';
import { useGameNames } from '@/hooks/useGameNames';
import { beltLaneLabel, entityListLabel } from '@/utils/entityLabel';
import { regionColour } from '@/utils/layoutColours';
import { IMPORT_CAUSE_WORDS, NOTHING, PLEASE_CHECK, PRODUCT_UNAVAILABLE } from '@/utils/blueprintPaste';
import type { DraftAccess } from '@/utils/importSessionModel';
import { pictureOf } from '@/utils/questionLayoutFeed';
import type { PastedBlueprint } from '@/worker/types';
import { Disclosure } from '@/controls/Disclosure';
import { GameName } from '@/controls/GameName';
import { ItemIcon } from '@/controls/FactorioIcon';
import { LaneRateField } from '@/components/LaneFactFields';

/** The parts of the part picker that a caller can show on their own: the section choices, the groups or copies, the cut lanes */
type PartRegion = 'sections' | 'groups' | 'cut';
const PART_REGIONS: readonly PartRegion[] = ['sections', 'groups', 'cut'];
/** The parts of the product picker: the product choices and the cut lanes */
type ProductRegion = 'products' | 'cut';
const PRODUCT_REGIONS: readonly ProductRegion[] = ['products', 'cut'];

/** What the last checked unit says: there is no empty selection */
const LAST_UNIT_NOTE = 'Unchecking it selects the whole paste again.';

interface PartPickerProps {
    pasted: PastedBlueprint;
    answers: ImportInputs["answers"];
    onAnswer: (key: string, value: string) => void;
    /** Takes an answer away (a supply emptied: the capacity applies again); without it an emptied supply is answered with '' */
    onClearAnswer?: (key: string) => void;
    /** Asks for exactly these unit keys; none is the whole paste */
    onSelect: (units: readonly number[]) => void;
    /** The unit keys a box takes, live while it is drawn and after: the count says what they hold. Null where no box is in play */
    counted?: readonly number[] | null;
    product_scope?: readonly number[];
    /** The regions to show, in their own order; all of them by default */
    regions?: readonly PartRegion[];
    /** Opens the question a cut lane with no item waits on; without it the lane names it in words */
    onOpenLane?: (lane: ImportCutLane, asked: CutLaneAsk) => void;
    /** The kept entries of the supply fields: an entry with a problem survives leaving the field and keeps Import off */
    drafts?: DraftAccess;
}

type PartCutLane = ImportCutLane & {
    terminal_lanes?: readonly { place: number; lane: number; capacity: number }[];
};

const WHOLE = 'whole';
const machinesText = (count: number) => `${count} ${count === 1 ? 'machine' : 'machines'}`;
const machineNames = (ids: number[]) => ids.length === 0 ? 'No clocked machines'
    : entityListLabel('machine', ids);
const sameSet = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every(value => b.includes(value));
const listed = (words: string[]) => words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
const laneText = (lane: { place: number; lane: number }) => beltLaneLabel(lane.place, lane.lane);

function Swatch({ part }: { part: number }) {
    return <Box component="span" sx={{ display: 'inline-block', width: 14, height: 14, bgcolor: regionColour(part), border: '1px solid', borderColor: 'text.primary', borderRadius: '2px', verticalAlign: 'text-bottom', mr: 0.75 }} />;
}

/** What a cut lane with no item waits on: the ore of the drill that feeds it, or its own item question */
export type CutLaneAsk = 'drill' | 'item';
const ASK_WORDS: Record<CutLaneAsk, string> = { drill: 'Waiting for drill', item: 'Item needed' };

interface SupplyFieldProps {
    lane: ImportCutLane & { supply_key: string };
    answer: string | ItemRef | null | undefined;
    onAnswer: (key: string, value: string) => void;
    onClearAnswer?: (key: string) => void;
    drafts?: DraftAccess;
}

const hasSupply = (lane: ImportCutLane): lane is SupplyFieldProps['lane'] => lane.supply_key !== undefined;

/** The supply the user can state for a lane; until then the lane's capacity, marked to check. The caller lays its pieces out. */
export function SupplyField({ lane, answer, onAnswer, onClearAnswer, drafts }: SupplyFieldProps) {
    const typed = answer == null || isItemRef(answer) ? NaN : Number(answer);
    const stated = answer !== undefined && Number.isFinite(typed) && typed > 0;
    return <>
        <LaneRateField label="Supply, items a second" sx={{ width: 190 }} value={stated ? typed : lane.capacity} input_aria_label={`Supply of ${laneText(lane)}`}
            {...drafts && { draft: drafts.get(lane.supply_key, lane.item), onDraftChange: draft => drafts.set(lane.supply_key, lane.item, draft) }}
            onChange={value => {
                if (value !== undefined) onAnswer(lane.supply_key, String(value));
                else if (onClearAnswer) onClearAnswer(lane.supply_key);
                else onAnswer(lane.supply_key, '');
            }} />
        {!stated && <Chip size="small" label={PLEASE_CHECK} color="warning" variant="outlined" />}
        {!stated && <Typography variant="caption" color="textSecondary">the lane's capacity; what feeds it is not in the selection</Typography>}
    </>;
}

/** One lane where the selection is cut: where items come in (with the supply the user can state) or go out */
function CutLane({ lane, asked, nothing, answer, onAnswer, onClearAnswer, onOpen, drafts }: {
    lane: PartCutLane;
    asked: CutLaneAsk | null;
    /** The user answered that the lane is empty */
    nothing: boolean;
    answer: string | ItemRef | null | undefined;
    onAnswer: (key: string, value: string) => void;
    onClearAnswer?: (key: string) => void;
    /** Opens the question the lane waits on, where the dialog can */
    onOpen?: (asked: CutLaneAsk) => void;
    drafts?: DraftAccess;
}) {
    const blank = lane.empty || asked === null ? <Typography variant="body2" color="textSecondary">{!lane.empty ? 'item unknown' : nothing ? NOTHING : 'empty'}</Typography>
        : onOpen ? <ActionLink variant="body2" onClick={() => onOpen(asked)}>{ASK_WORDS[asked]}</ActionLink>
        : <Typography variant="body2" color="textSecondary">{ASK_WORDS[asked]}</Typography>;
    const item = lane.item === null ? blank : <>
        <ItemIcon item={lane.item} size={20} alt="" /><Typography variant="body2" sx={{ minWidth: 120 }}><GameName id={lane.item} with_quality_pip /></Typography></>;
    return <Box data-cut-lane={lane.supply_key ?? `drops:${lane.line}:${lane.lane}`} sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
        <Typography variant="body2" sx={{ minWidth: 190 }}>{lane.role === 'takes' ? 'Takes from' : 'Drops on'} {laneText(lane)}</Typography>
        {item}
        {lane.role === 'takes' && hasSupply(lane) && <SupplyField lane={lane} answer={answer} onAnswer={onAnswer} onClearAnswer={onClearAnswer} drafts={drafts} />}
        {lane.terminal_lanes?.map(terminal => <Typography key={`${terminal.place}/${terminal.lane}`} variant="caption" color="textSecondary">
            {laneText(terminal)} carries {formatNumberText(terminal.capacity)} a second
        </Typography>)}
        {lane.role === 'drops' && lane.target && <Typography variant="caption" color="textSecondary">the setpoint of this section</Typography>}
    </Box>;
}

/** Where the selection is cut: each lane it takes from (with the supply the user can state) or drops on */
export function CutLanes({ lanes, questions, answers, onAnswer, onClearAnswer, onOpenLane, drafts }: Pick<PartPickerProps, 'answers' | 'onAnswer' | 'onClearAnswer' | 'onOpenLane' | 'drafts'> & {
    lanes: readonly ImportCutLane[];
    questions: PastedBlueprint['questions'];
}) {
    if (lanes.length === 0) return null;
    return <Box role="group" aria-label="Where the selection is cut" sx={{ display: 'flex', flexDirection: 'column', gap: 0.75, p: 1, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
        <Typography variant="subtitle2">Where the selection is cut: the belts it touches</Typography>
        {lanes.map(lane => <CutLane key={`${lane.role}:${lane.line}:${lane.lane}`} lane={lane}
            asked={lane.awaits_drill_ore === true ? 'drill'
                : questions.some(question => question.kind === 'lane-item' && question.subject.entity_number === lane.line && question.subject.lane === lane.lane) ? 'item' : null}
            nothing={answers[`lane-item:${lane.line}:${lane.lane}`] === null}
            answer={lane.supply_key === undefined ? undefined : answers[lane.supply_key]} onAnswer={onAnswer} onClearAnswer={onClearAnswer}
            onOpen={onOpenLane && (asked => onOpenLane(lane, asked))} drafts={drafts} />)}
    </Box>;
}

export function ProductPicker({ pasted, answers, onAnswer, onClearAnswer, onOpenLane, drafts, requested, onSelect, within_section = false, regions = PRODUCT_REGIONS }: Pick<PartPickerProps, 'pasted' | 'answers' | 'onAnswer' | 'onClearAnswer' | 'onOpenLane' | 'drafts'> & {
    requested: ItemRef | null;
    within_section?: boolean;
    onSelect: (item: ItemRef | null) => void;
    /** The regions to show; all of them by default */
    regions?: readonly ProductRegion[];
}) {
    const heading = within_section ? 'Product to clock' : 'Section to clock';
    const selected = sameItem(pasted.selection?.product, requested) ? requested : null;
    const selected_index = pasted.products?.findIndex(product => sameItem(product.item, selected)) ?? -1;
    return <Box data-part-picker="" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        {regions.includes('products') && <>
        <Typography variant="subtitle2">{heading}</Typography>
        {selected === null && <Typography variant="caption" color="textSecondary">{within_section ? IMPORT_CAUSE_WORDS.sectionProduct : IMPORT_CAUSE_WORDS.product}</Typography>}
        <RadioGroup aria-label={heading} value={selected_index} onChange={(_, value) => onSelect(pasted.products?.[Number(value)]?.item ?? null)}>
            {pasted.products?.map((product, index) => <FormControlLabel key={index} value={index} control={<Radio size="small" />}
                disabled={product.unavailable !== undefined}
                label={<Box component="span" sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center', flexWrap: 'wrap' }}>
                    <Swatch part={index + 1} /><ItemIcon item={product.item} size={20} alt="" />
                    <GameName id={product.item} with_quality_pip />
                    {product.unavailable !== undefined && <Typography component="span" variant="caption" sx={{ ml: 1 }}>{PRODUCT_UNAVAILABLE[product.unavailable]}</Typography>}
                </Box>} />)}
        </RadioGroup>
        {requested !== null && <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            {selected !== null && <Typography variant="body2" role="status" data-part-status="" sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center' }}>
                Selected product: <ItemIcon item={selected} size={20} alt="" /><span><GameName id={selected} with_quality_pip />.</span>
            </Typography>}
            <Button size="small" onClick={() => onSelect(null)}>{within_section ? 'Clear product selection' : 'Clear selection'}</Button>
        </Box>}
        </>}
        {regions.includes('cut') && selected !== null && <CutLanes lanes={pasted.selection?.lanes ?? []} questions={pasted.questions} answers={answers} onAnswer={onAnswer} onClearAnswer={onClearAnswer} onOpenLane={onOpenLane} drafts={drafts} />}
    </Box>;
}

/**
 * The picker of the part to clock, on a paste that is cut at its belts into two or more parts. When a product narrows
 * the import, the picker stays on the manual scope. Every control asks for a set of unit keys.
 */
export function PartPicker({ pasted, answers, onAnswer, onClearAnswer, onOpenLane, drafts, onSelect, counted = null, product_scope, regions = PART_REGIONS }: PartPickerProps) {
    const { recipeLabel } = useGameNames();
    const note_id = useId();
    if (pasted.parts.length < 2) return null;
    const picture = pictureOf(pasted);
    const { parts, units, selection } = pasted;
    const machine_rows = new Map(picture.entities.flatMap(entity =>
        entity.row?.list === 'machines' ? [[entity.entity_number, entity.row.id] as const] : []));
    const machineOf = (number: number) => picture.machines.find(machine => machine.id === machine_rows.get(number));
    const unitsOf = (part: ImportPart): ImportUnit[] => units.filter(unit => part.units.includes(unit.key)).sort((a, b) => a.key - b.key);
    // Only clocked machines have a number on the layout and in the list.
    const machineIds = (unit: ImportUnit) => unit.machines.flatMap(number => {
        const id = machine_rows.get(number);
        return id === undefined ? [] : [id];
    });
    const machineCount = (keys: readonly number[]) => units.filter(unit => keys.includes(unit.key)).reduce((sum, unit) => sum + machineIds(unit).length, 0);
    const total = machineCount(units.map(unit => unit.key));
    const taken = product_scope ?? selection?.units ?? [];
    const taken_parts = [...new Set(units.filter(unit => taken.includes(unit.key)).map(unit => unit.part))];
    const picked_part = parts.findIndex(part => sameSet(part.units, taken));
    const value = taken.length === 0 ? WHOLE : picked_part >= 0 ? `part:${parts[picked_part].key}` : '';
    const partName = (part: ImportPart) => {
        const recipes = [...new RecipeSet(unitsOf(part).flatMap(unit => unit.machines.flatMap(number => {
            const recipe = machineOf(number)?.recipe;
            return recipe ? [recipe] : [];
        })))];
        const copies = part.copies === undefined ? '' : `${part.copies} copies, `;
        return `Section ${parts.indexOf(part) + 1}: ${copies}${machinesText(machineCount(part.units))}${recipes.length > 0 ? `, ${recipes.map(recipeLabel).join(', ')}` : ''}`;
    };
    const only_part = taken_parts.length === 1 ? parts.find(part => part.key === taken_parts[0]) : undefined;
    const selection_count = only_part?.copies !== undefined ? `${taken.length} of ${only_part.copies} copies, `
        : parts.some(part => part.copies !== undefined) ? '' : `${taken.length} of ${units.length} groups, `;
    const status = taken.length === 0 ? `The whole paste: ${machinesText(total)}`
        : picked_part >= 0 ? `Section ${picked_part + 1} picked: ${machinesText(machineCount(taken))}`
            : `Custom selection: ${selection_count}${machineCount(taken)} of ${total} machines, from ${listed(taken_parts.map(key => `section ${parts.findIndex(part => part.key === key) + 1}`))}`;
    const box_count = counted === null ? '' : (() => {
        const containing = parts.find(part => counted.every(key => part.units.includes(key)));
        const noun = containing?.copies !== undefined ? (counted.length === 1 ? 'copy' : 'copies')
            : parts.some(part => part.copies !== undefined && counted.some(key => part.units.includes(key))) ? null
            : (counted.length === 1 ? 'group' : 'groups');
        return noun === null ? '' : ` (${counted.length} ${noun})`;
    })();
    const toggle = (key: number) => onSelect(taken.includes(key) ? taken.filter(unit => unit !== key) : [...taken, key].sort((a, b) => a - b));
    const clearable = taken.length > 0;
    const last_unit = taken.length === 1 ? taken[0] : null;
    return <Box data-part-picker="" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        {regions.includes('sections') && <>
        <Typography variant="subtitle2">Section to clock</Typography>
        <Typography variant="caption" color="textSecondary">Pick a section here or on the layout. A box takes each group or copy with a machine centre inside.</Typography>
        <RadioGroup aria-label="Section to clock" value={value} onChange={(_, next) => onSelect(next === WHOLE ? [] : parts.find(part => `part:${part.key}` === next)?.units ?? [])}>
            <FormControlLabel value={WHOLE} control={<Radio size="small" />} label={`The whole paste (${machinesText(total)})`} />
            {parts.map((part, index) => <FormControlLabel key={part.key} value={`part:${part.key}`} control={<Radio size="small" />}
                label={<span><Swatch part={index + 1} />{partName(part)}</span>} />)}
        </RadioGroup>
        <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
            <Typography variant="body2" role="status" aria-live="polite" data-part-status="">{status}</Typography>
            {clearable && <Button size="small" onClick={() => onSelect([])}>Clear selection</Button>}
        </Box>
        {/* the line always takes its room, so that the count appearing while a box is drawn moves nothing under the pointer */}
        <Typography variant="body2" aria-live="polite" data-box-count="" sx={{ minHeight: '1.5em' }}>
            {counted !== null && counted.length > 0 && `The selection takes ${machineCount(counted)} of ${total} machines${box_count}`}
        </Typography>
        </>}
        {regions.includes('groups') && <>
        <Typography variant="caption" color="textSecondary">Inserters join machines in a group. A belt does not join groups.</Typography>
        {parts.map((part, index) => <Disclosure key={part.key} summary={`${part.copies === undefined ? 'Groups' : 'Copies'} in section ${index + 1}`}>
            {unitsOf(part).map((unit, ordinal) => <Box key={unit.key} data-unit-key={unit.key}>
                <FormControlLabel control={<Checkbox size="small" checked={taken.includes(unit.key)} onChange={() => toggle(unit.key)}
                    slotProps={{ input: { 'aria-describedby': last_unit === unit.key ? note_id : undefined } }} />}
                    label={part.copies === undefined ? `Group ${ordinal + 1}: ${machineNames(machineIds(unit))}` : `Copy ${ordinal + 1} of ${part.copies}`} />
                {last_unit === unit.key && <Typography id={note_id} variant="caption" color="textSecondary">{LAST_UNIT_NOTE}</Typography>}
            </Box>)}
        </Disclosure>)}
        </>}
        {regions.includes('cut') && product_scope === undefined && selection !== null && <CutLanes lanes={selection.lanes} questions={pasted.questions} answers={answers} onAnswer={onAnswer} onClearAnswer={onClearAnswer} onOpenLane={onOpenLane} drafts={drafts} />}
    </Box>;
}
