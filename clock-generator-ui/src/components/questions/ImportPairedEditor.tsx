import { Box, Link, Typography } from '@mui/material';
import type { ImportCutLane, ImportInputs } from 'clock-generator/browser';
import { isItemRef, OUTPUT_END_ANSWERS, sameItem, type ItemRef, type OutputEndAnswer } from 'clock-generator/light';
import type { ReactNode } from 'react';
import { useGameNames } from '@/hooks/useGameNames';
import {
    ANOTHER_ITEM, FOUND_IN_BLUEPRINT, laneFeedConflictText, laneFeedName, NOTHING, OUTPUT_END_ANSWER_TEXT, outsideFeedText, PICK_AN_ITEM, POSSIBLE_ITEMS, questionText,
    SHARING_ANSWER_TEXT, SUGGESTED_FUEL,
} from '@/utils/blueprintPaste';
import type { DraftAccess, SessionRow } from '@/utils/importSessionModel';
import { STATE_TEXT, wordValue, type LaneState } from './importPanelWords';
import { pictureNumberOf } from '@/utils/selectionIds';
import { MINED_NO_QUALITY } from '@/utils/minedItems';
import { GameName } from '@/controls/GameName';
import { ItemPickerField, ItemPickerSuggestions } from '@/controls/ItemPickerField';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { ConfirmationChoiceField, LaneRateField, LaneSharingField } from '@/components/LaneFactFields';
import { LinkedText } from './PictureLink';
import { SupplyField } from './PartPicker';
import type { PastedBlueprint } from '@/worker/types';

type Answer = ImportInputs['answers'][string];

const STATE_COLOUR: Partial<Record<LaneState, string>> = { answered: 'success.main', conflict: 'error.main', open: 'warning.main' };

/** The state of a value: its mark beside its word, both shown, the mark hidden from the screen reader */
export function StateMark({ state }: { state: LaneState }) {
    const { mark, text } = STATE_TEXT[state];
    return <Box component="span" data-state={state} sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center', minWidth: 92, color: STATE_COLOUR[state] ?? 'text.secondary' }}>
        <span aria-hidden="true">{mark}</span><Typography variant="body2" component="span">{text}</Typography>
    </Box>;
}

const OUTPUT_END_OPTIONS: readonly { value: OutputEndAnswer; label: string }[] = OUTPUT_END_ANSWERS.map(value => ({ value, label: OUTPUT_END_ANSWER_TEXT[value] }));

/** The two lanes of the belt: the side of lane 1 and of lane 2 on its stretch, and the belt's way */
export interface PairLayout {
    place: number;
    first: number;
    sides: readonly [string, string] | null;
    heading: string | null;
}

interface EditorProps {
    pasted: PastedBlueprint;
    answers: ImportInputs['answers'];
    onAnswer: (key: string, value: string | ItemRef | null) => void;
    onClearAnswer: (key: string) => void;
    item_names: readonly string[];
    mined_item_names: readonly string[];
    drafts: DraftAccess;
    /** The lane its field has focus: the drawing emphasizes that half */
    onFocusLane?: (lane: 1 | 2 | null) => void;
}

const positive = (answer: Answer | number | undefined): number | undefined => {
    if (answer === undefined || answer === null || isItemRef(answer)) return undefined;
    const rate = Number(answer);
    return Number.isFinite(rate) && rate > 0 ? rate : undefined;
};

/** The item field of a lane or drill: the suggestions by name, Another item and what the question says of its fuel or conflict */
function ItemChoice({ row, columns, pasted, answers, onAnswer, item_names, mined_item_names }: Pick<EditorProps, 'pasted' | 'answers' | 'onAnswer' | 'item_names' | 'mined_item_names'> & {
    row: SessionRow; columns?: readonly ItemRef[];
}) {
    const { itemLabel } = useGameNames();
    const question = row.question!;
    const candidates = question.candidates.filter(isItemRef);
    const value = isItemRef(row.value) ? row.value : null;
    const attempted = answers[row.key];
    const conflict = row.source === 'conflict' ? question.feed_conflict : undefined;
    // the picture gives a loader and a belt piece no number of their own
    const said = conflict?.source === 'inserter' ? { ...conflict, entity_number: pictureNumberOf(pasted, conflict.entity_number) } : conflict;
    const outside = outsideFeedText(question);
    const text = questionText(question, itemLabel);
    const drill = question.kind === 'drill-ore';
    return <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
        {outside !== undefined && <Typography variant="body2" sx={{ flexBasis: '100%' }}>{outside}</Typography>}
        <ItemPickerSuggestions labelled options={candidates} columns={columns} value={value} inferred={row.source === 'inferred' ? value : null}
            conflict={conflict && isItemRef(attempted) ? attempted : null} onChange={item => onAnswer(row.key, item)}
            nothing={drill ? undefined : { label: NOTHING, selected: row.value === null, conflict: conflict !== undefined && attempted === null, onChoose: () => onAnswer(row.key, null) }} />
        {question.suggested_fuel !== undefined && <Typography variant="caption" color="textSecondary">
            {SUGGESTED_FUEL} · <GameName id={question.suggested_fuel} icon_size={16} />
        </Typography>}
        <ItemPickerField label={outside === undefined && candidates.length > 0 ? ANOTHER_ITEM : PICK_AN_ITEM} input_aria_label={text} value={value}
            sx={{ width: candidates.length > 0 ? 240 : 320, minWidth: 220 }}
            priority={{ label: question.reason === 'fuel' ? POSSIBLE_ITEMS : FOUND_IN_BLUEPRINT, items: candidates }}
            options={[...new Set([...candidates.map(item => item.name), ...(drill ? mined_item_names : item_names)])]} clearable={false}
            no_quality={drill ? MINED_NO_QUALITY : undefined} onChange={item => { if (item !== null) onAnswer(row.key, item); }} />
        {conflict && said && <Typography role="alert" variant="body2" color="error" sx={{ flexBasis: '100%' }}>
            <LinkedText text={laneFeedConflictText(said, itemLabel)} names={conflict.both_reach ? [] : [{ name: laneFeedName(said), entity: { entity_number: conflict.entity_number } }]} />
        </Typography>}
    </Box>;
}

/** One lane of a pair: its heading (number, side, state) and its field, a group named the way the drawing names it; `nothing` where the user answered that it is empty */
function LaneRow({ pair, lane, state, item, nothing = false, children, question_key, onFocusLane }: {
    pair: PairLayout; lane: 1 | 2; state: LaneState; item: ItemRef | null; nothing?: boolean; children?: ReactNode; question_key?: string; onFocusLane?: (lane: 1 | 2 | null) => void;
}) {
    const { itemLabel } = useGameNames();
    const side = pair.sides?.[lane - 1] ?? null;
    const name = [`Belt ${pair.place}`, pair.heading, `lane ${lane}`, side, item !== null ? itemLabel(item) : nothing ? NOTHING : null, STATE_TEXT[state].text.toLowerCase()].filter(Boolean).join(', ');
    return <Box role="group" aria-label={name} data-question={question_key} data-answered={state === 'answered' ? '' : undefined} data-lane={lane}
        onFocus={() => onFocusLane?.(lane)}
        sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, p: 1, border: '1px solid', borderColor: state === 'conflict' ? 'error.main' : 'divider', borderRadius: 1, minWidth: 0, flex: '1 1 0' }}>
        <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
            <Typography variant="subtitle2" component="span">Lane {lane}{side && <Typography component="span" variant="body2" color="textSecondary"> · {side[0].toUpperCase() + side.slice(1)}</Typography>}</Typography>
            <StateMark state={state} />
            {question_key === undefined && item !== null && <GameName id={item} icon_size={18} with_quality_pip />}
        </Box>
        {children}
    </Box>;
}

/** A lane with no question in the table: the import's item (fixed), a settled empty lane, or one that waits for its drill */
function settledLane(cut: readonly ImportCutLane[], first: number, lane: 1 | 2, item: ItemRef | null): LaneState {
    if (item !== null) return 'fixed';
    return cut.some(it => it.line === first && it.lane === lane && it.awaits_drill_ore === true) ? 'pending' : 'empty';
}

/** The pair of a belt the picture does not have, from its rows: its lanes by number, with no side or way */
function pairOfRows(rows: readonly SessionRow[]): PairLayout | null {
    const subject = rows[0]?.subject;
    return subject === undefined || subject.place === null ? null : { place: subject.place, first: subject.first, sides: null, heading: null };
}

/** The width of the pair, not of the window, from which its lanes stand side by side: each then has room for the item field and its supply */
const SIDE_BY_SIDE = '@container lane-pair (min-width: 720px)';

/** The pair's box: a fieldset named by the belt and its way, lane 1 to the left of lane 2, or above it where the box is narrow */
function Pair({ pair, children }: { pair: PairLayout; children: ReactNode }) {
    return <Box component="fieldset" sx={{ border: 0, p: 0, m: 0, minWidth: 0, containerType: 'inline-size', containerName: 'lane-pair' }}>
        {/* the heading above says the belt and its way; the legend names the group for a screen reader */}
        <Box component="legend" sx={VISUALLY_HIDDEN}>{[`Belt ${pair.place}`, pair.heading].filter(Boolean).join(', ')}</Box>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, [SIDE_BY_SIDE]: { flexDirection: 'row' } }}>{children}</Box>
    </Box>;
}

interface ImportPairedEditorProps extends EditorProps {
    /** What the stop shows: both lanes' items with their supplies, both lanes' rates, or one subject (sharing, ends, a drill or a key with no place) */
    part: 'items' | 'rates' | 'sharing' | 'end' | 'drill' | 'key';
    rows: readonly SessionRow[];
    pair: PairLayout | null;
    /** The item of a lane the import gives (no question): fixed */
    laneItem: (first: number, lane: 1 | 2) => ItemRef | null;
    cut_lanes: readonly ImportCutLane[];
    onOpenDrill?: (line: number) => void;
}

/**
 * The editor below the picture: one subject at a time. A belt's items or rates are a pair, lane 1 first whatever
 * the belt's way, each lane with its own state and its own answer, and its supply below its item; sharing, output ends and
 * drills are one field each.
 * Every control is the shared one; nothing is answered here that the user did not choose.
 */
export function ImportPairedEditor({ part, rows, pair, laneItem, cut_lanes, pasted, answers, onAnswer, onClearAnswer, item_names, mined_item_names, drafts, onFocusLane, onOpenDrill }: ImportPairedEditorProps) {
    const { itemLabel } = useGameNames();
    const choice = { pasted, answers, onAnswer, item_names, mined_item_names };
    const lanes_of = pair ?? (part === 'items' ? pairOfRows(rows) : null);
    if ((part === 'items' || part === 'rates') && lanes_of !== null) {
        const kind = part === 'items' ? 'lane-item' : 'lane-export';
        const lane_rows = ([1, 2] as const).map(lane => {
            const supply_row = part === 'items' ? rows.find(row => row.kind === 'lane-supply' && row.lane === lane) : undefined;
            const cut = supply_row && cut_lanes.find(it => it.supply_key === supply_row.key);
            const supply = supply_row && cut && <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', mt: 0.5 }}>
                <SupplyField lane={{ ...cut, supply_key: supply_row.key }} answer={answers[supply_row.key]} onAnswer={onAnswer} onClearAnswer={onClearAnswer} drafts={drafts} />
            </Box>;
            return { lane, supply, row: rows.find(row => row.kind === kind && row.lane === lane), known: laneItem(lanes_of.first, lane) ?? supply_row?.item ?? null };
        // where the picture has no such belt, nothing says what its other lane holds
        }).filter(({ row, supply, known }) => pair !== null || row !== undefined || supply !== undefined || known !== null);
        // the suggestions of both lanes line up in one set of columns
        const columns = lane_rows.flatMap(({ row }) => row?.question?.candidates.filter(isItemRef) ?? [])
            .filter((item, index, all) => all.findIndex(other => sameItem(other, item)) === index);
        return <Pair pair={lanes_of}>
            {lane_rows.map(({ lane, row, supply, known: item }) => {
                if (row === undefined) {
                    const state = part === 'items' ? settledLane(cut_lanes, lanes_of.first, lane, item) : (item === null ? 'empty' : 'fixed');
                    return <LaneRow key={lane} pair={lanes_of} lane={lane} state={state} item={item} onFocusLane={onFocusLane}>
                        {state === 'pending' && onOpenDrill && <Typography variant="body2">
                            Waiting for drill: <Link component="button" type="button" variant="body2" onClick={() => onOpenDrill(lanes_of.first)}>choose what the drill mines</Link>
                        </Typography>}
                        {part === 'rates' && <Typography variant="body2" color="textSecondary">No export rate is asked for this lane.</Typography>}
                        {supply}
                    </LaneRow>;
                }
                const row_item = part === 'items' ? (isItemRef(row.value) ? row.value : null) : row.item ?? null;
                return <LaneRow key={lane} pair={lanes_of} lane={lane} state={row.source} item={row_item} nothing={part === 'items' && row.value === null} question_key={row.key} onFocusLane={onFocusLane}>
                    {part === 'items' ? <ItemChoice row={row} columns={columns} {...choice} />
                        : <RateChoice row={row} drafts={drafts} onAnswer={onAnswer} />}
                    {supply}
                </LaneRow>;
            })}
        </Pair>;
    }
    return <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        {rows.map(row => {
            const question = row.question;
            if (question === undefined) return null;
            const text = questionText(question, itemLabel);
            return <Box key={row.key} role="group" aria-label={`${text}, ${STATE_TEXT[row.source].text.toLowerCase()}`} data-question={row.key}
                data-answered={row.source === 'answered' ? '' : undefined} sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
                <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                    <Typography variant="body2">{text}</Typography><StateMark state={row.source} />
                </Box>
                <SingleChoice row={row} text={text} {...choice} onClearAnswer={onClearAnswer} drafts={drafts} />
            </Box>;
        })}
    </Box>;
}

/** A lane's export rate: a positive number, its entry kept by the dialog so a bad one survives a move and keeps Import off */
function RateChoice({ row, drafts, onAnswer }: { row: SessionRow; drafts: DraftAccess; onAnswer: EditorProps['onAnswer'] }) {
    const { itemLabel } = useGameNames();
    const item = row.item ?? null;
    return <LaneRateField label="Items a second" mode="positive" sx={{ width: 170 }} input_aria_label={row.question ? questionText(row.question, itemLabel) : row.key}
        value={positive(row.source === 'answered' ? row.value : row.override)} draft={drafts.get(row.key, item)}
        onDraftChange={draft => drafts.set(row.key, item, draft)} onChange={value => { if (value !== undefined) onAnswer(row.key, String(value)); }} />;
}

/** The one field of a subject that is not a lane pair */
function SingleChoice({ row, text, pasted, answers, onAnswer, onClearAnswer, item_names, mined_item_names, drafts }: Pick<EditorProps, 'pasted' | 'answers' | 'onAnswer' | 'onClearAnswer' | 'item_names' | 'mined_item_names' | 'drafts'> & { row: SessionRow; text: string }) {
    const question = row.question!;
    switch (question.kind) {
        case 'lane-sharing': {
            const word = wordValue(row.value);
            const value = word === 'shared' || word === 'per_copy' ? word : undefined;
            return <LaneSharingField value={value} owner_name={text} confirmation={SHARING_ANSWER_TEXT} onChange={answer => { if (answer !== undefined) onAnswer(row.key, answer); }} />;
        }
        case 'output-end': {
            const chosen = wordValue(row.override ?? row.value), default_word = wordValue(question.default_answer);
            const value = OUTPUT_END_ANSWERS.find(answer => answer === chosen);
            const fallback = OUTPUT_END_ANSWERS.find(answer => answer === default_word);
            return <ConfirmationChoiceField value={value} options={OUTPUT_END_OPTIONS} owner_name={text} onChange={answer => onAnswer(row.key, answer)}
                default_state={fallback === undefined ? undefined : { value: fallback, active: row.override === undefined }}
                onReset={() => onClearAnswer(row.key)} />;
        }
        case 'lane-export': return <RateChoice row={row} drafts={drafts} onAnswer={onAnswer} />;
        default: return <ItemChoice row={row} pasted={pasted} answers={answers} onAnswer={onAnswer} item_names={item_names} mined_item_names={mined_item_names} />;
    }
}
