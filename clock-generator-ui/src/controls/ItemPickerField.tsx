import ArrowDropDown from '@mui/icons-material/ArrowDropDown';
import { Box, Button, FormControl, FormHelperText, IconButton, InputAdornment, InputLabel, OutlinedInput, Tooltip, Typography } from '@mui/material';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { useContext, useId, useState, type ReactNode } from 'react';
import { NoQualityRecipesContext, SearchOnlyRecipesContext, useGameNames } from '@/hooks/useGameNames';
import { sameItem, type ItemRef, type RecipeRef } from 'clock-generator/light';
import { FactorioIcon, ItemIcon } from './FactorioIcon';
import { FilterItemPicker } from './FilterItemPicker';
import { SUGGESTION_LIMIT } from '@/utils/itemSuggestions';

const itemKey = (item: ItemRef) => `${item.name}:${item.quality}`;
/** The width a labelled suggestion's column takes at most: a box narrower than all of them wraps the suggestions */
const SUGGESTION_COLUMN_PX = 150;
const CONFLICTS = 'conflicts with its feed';

/**
 * The first eight suggested items, each applied immediately at its offered quality. `labelled` names each with its icon,
 * quality pip and full name, in the column `columns` gives it (so the same item lines up across rows), with its state in words.
 */
export function ItemPickerSuggestions({ options, value, onChange, labelFor = label => label, labelled = false, recipe = false, columns, inferred, conflict, nothing }: {
    options: readonly ItemRef[];
    value: ItemRef | null | undefined;
    onChange: (item: ItemRef) => void;
    labelFor?: (itemLabel: string) => string;
    /** Names each suggestion in a row of its own group, rather than an icon alone */
    labelled?: boolean;
    /** Entries are recipes rather than items */
    recipe?: boolean;
    /** The order of the columns the labelled suggestions take, shared by the rows that line up; the options' own order by default */
    columns?: readonly ItemRef[];
    /** The item the import infers for the field, marked as inferred; no answer is written for it */
    inferred?: ItemRef | null;
    /** The item that conflicts with what feeds the lane */
    conflict?: ItemRef | null;
    /** The labelled choice of no item, in a column after the items; shown without suggestions too */
    nothing?: { label: string; selected: boolean; conflict: boolean; onChoose: () => void };
}) {
    const { itemLabel, recipeLabel } = useGameNames();
    const nameOf = recipe ? recipeLabel : itemLabel;
    const shown = options.slice(0, SUGGESTION_LIMIT);
    if (!labelled) {
        return shown.map(item => {
            const selected = sameItem(value, item);
            return <IconButton key={itemKey(item)} size="small" aria-label={labelFor(nameOf(item))} aria-pressed={selected}
                onClick={() => onChange(item)} sx={selected ? { outline: '2px solid', outlineColor: 'secondary.main' } : undefined}>
                <ItemIcon item={item} recipe={recipe} size={20} alt="" />
            </IconButton>;
        });
    }
    if (shown.length === 0 && nothing === undefined) return null;
    const order = columns ?? shown;
    const columnOf = (item: ItemRef) => {
        const at = order.findIndex(candidate => sameItem(candidate, item));
        return at < 0 ? undefined : at + 1;
    };
    const width = Math.max(order.length + (nothing === undefined ? 0 : 1), 1);
    const more = options.length - shown.length;
    // in a box too narrow for every column (a phone), the suggestions wrap in rows of their own width rather than overlap;
    // the box that measures it takes the whole row, as a size container has no width of its own
    const wraps = `@container (max-width: ${width * SUGGESTION_COLUMN_PX}px)`;
    return <Box sx={{ containerType: 'inline-size', width: '100%', minWidth: 0 }}><Box role="group" aria-label={labelFor(recipe ? 'Suggested recipes' : 'Suggested items')} sx={{
        display: 'grid', gridAutoFlow: 'row dense', gridTemplateColumns: `repeat(${width}, max-content)`, gap: 0.5, alignItems: 'center',
        [wraps]: { display: 'flex', flexWrap: 'wrap', '& > *': { gridColumn: 'auto' } },
    }}>
        {shown.map(item => {
            const selected = sameItem(value, item);
            const states = [selected ? 'selected' : null, sameItem(inferred, item) ? 'inferred' : null, sameItem(conflict, item) ? CONFLICTS : null].filter(Boolean);
            const column = columnOf(item);
            return <Button key={itemKey(item)} size="small" variant={selected ? 'contained' : 'outlined'} color={sameItem(conflict, item) ? 'error' : 'inherit'}
                aria-label={[labelFor(nameOf(item)), ...states].join(', ')} aria-pressed={selected} data-column={column}
                onClick={() => onChange(item)} startIcon={<ItemIcon item={item} recipe={recipe} size={20} alt="" />}
                sx={{ gridColumn: column, justifyContent: 'flex-start', textTransform: 'none', whiteSpace: 'nowrap', ...(sameItem(inferred, item) && { borderStyle: 'dashed' }) }}>
                {nameOf(item.name)}
            </Button>;
        })}
        {nothing && <Button size="small" variant={nothing.selected ? 'contained' : 'outlined'} color={nothing.conflict ? 'error' : 'inherit'}
            aria-label={[labelFor(nothing.label), nothing.selected ? 'selected' : null, nothing.conflict ? CONFLICTS : null].filter(Boolean).join(', ')} aria-pressed={nothing.selected}
            data-column={width} onClick={nothing.onChoose} sx={{ gridColumn: width, justifyContent: 'flex-start', textTransform: 'none', whiteSpace: 'nowrap' }}>{nothing.label}</Button>}
        {more > 0 && <Typography variant="caption" color="textSecondary" sx={{ gridColumn: '1 / -1', flexBasis: '100%' }}>{more} more in Another item</Typography>}
    </Box></Box>;
}

/** What the field and its picker say for what they pick */
const CHOOSE = { item: 'Choose an item', fluid: 'Choose an item or fluid', recipe: 'Choose a recipe', machine: 'Choose a machine' } as const;

interface FieldProps {
    label: string;
    input_aria_label: string;
    options: readonly string[];
    read_only?: boolean;
    /** What the empty field says, in place of the "Choose …" prompt (a read-only lane: "No item") */
    placeholder?: string;
    input_id?: string;
    /** Extra element id(s) appended to `aria-describedby` on the field input. */
    input_describedby?: string;
    /** Visible heading for the opened picker dialog. */
    picker_title?: string;
    /** Custom label for the clear button in the opened picker dialog. */
    clear_label?: string;
    /** Hides the clear button in the picker when there is no value to clear. */
    hide_clear_when_empty?: boolean;
    required?: boolean;
    error_text?: string;
    sx?: object;
    size?: 'small' | 'medium';
    /** Shows the icon alone, with the name in a tooltip */
    icon_only?: boolean;
    /** The icon at the start of the field, in place of the value's own (a machine's, with its quality) */
    icon?: ReactNode;
    /** A line under the chosen entry's name in the picker */
    detailOf?: (id: string) => string | undefined;
}

/** An item with its quality: the item+quality picker */
interface ItemFieldProps extends FieldProps {
    kind?: 'item';
    value: ItemRef | null;
    onChange: (value: ItemRef | null) => void;
    /** Offers the fluids too */
    allow_fluids?: boolean;
    /** A first tab of entries, each at its own quality */
    priority?: { label: string; items: readonly ItemRef[] };
    /** Right-click and Clear item empty the field; true by default */
    clearable?: boolean;
    /** Block markers among the options, which have no quality */
    locked_names?: readonly string[];
    /** Why no option has a quality, where none has one */
    no_quality?: string;
}

/** A machine's recipe with its quality. */
interface RecipeFieldProps extends FieldProps {
    kind: 'recipe';
    value: RecipeRef | null;
    onChange: (value: RecipeRef | null) => void;
    /** A first tab of entries, each at its own quality */
    priority?: { label: string; items: readonly RecipeRef[] };
    allow_custom?: boolean;
    search_only_ids?: readonly string[];
    locked_names?: readonly string[];
}

/** A research recipe or a machine by its id */
interface NameFieldProps extends FieldProps {
    kind: 'recipe-name' | 'machine';
    value: string | null;
    onChange: (value: string | null) => void;
    allow_custom?: boolean;
    /** Recipes a typed search finds beyond the options, in place of the page's */
    search_only_ids?: readonly string[];
}

function picksName(props: ItemFieldProps | RecipeFieldProps | NameFieldProps): props is NameFieldProps {
    return props.kind === 'recipe-name' || props.kind === 'machine';
}

/** An inline field that opens the shared category picker: an item with its quality, a recipe or a machine. */
export function ItemPickerField(props: ItemFieldProps | RecipeFieldProps | NameFieldProps) {
    const { label, input_aria_label, options, read_only = false, placeholder, input_id, input_describedby, picker_title, clear_label, hide_clear_when_empty = false, required, error_text, sx, size = 'small', icon_only = false, icon, detailOf } = props;
    const generated_id = useId();
    const id = input_id ?? generated_id;
    const { itemLabel, recipeLabel } = useGameNames();
    const search_only_context = useContext(SearchOnlyRecipesContext);
    const no_quality_recipes = useContext(NoQualityRecipesContext);
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const close = () => setAnchor(null);
    const kind = props.kind ?? 'item';
    const recipe = props.kind === 'recipe' || props.kind === 'recipe-name';
    const named = picksName(props);
    const item_props = props.kind === undefined || props.kind === 'item' ? props : undefined;
    const value: ItemRef | null = named
        ? props.value ? { name: props.value, quality: 'normal' } : null
        : props.value;
    const choose = CHOOSE[recipe ? 'recipe' : kind === 'machine' ? 'machine' : item_props?.allow_fluids ? 'fluid' : 'item'];
    // the tooltip and screen reader include the quality that the field shows as a pip
    const shown = value === null ? '' : recipe ? recipeLabel(value) : itemLabel(value);
    const text = value === null ? '' : recipe ? recipeLabel(value.name) : itemLabel(value.name);
    // the whole name with its quality describes the control, in an icon-only field too, whose text is empty
    const described_by = [value ? `${id}-value` : null, error_text ? `${id}-error` : null, input_describedby].filter(Boolean).join(' ') || undefined;
    const clearable = kind !== 'machine' && (item_props?.clearable ?? true);
    const offered = kind !== 'item' && value && !options.includes(value.name) ? [value.name, ...options] : options;
    const change = (next: ItemRef | null) => {
        if (picksName(props)) props.onChange(next?.name ?? null);
        else props.onChange(next);
    };
    const start_icon = value === null ? null : icon ?? (named ? <FactorioIcon name={value.name} recipe={recipe} size={20} alt="" />
        : <ItemIcon item={value} recipe={recipe} size={20} alt={icon_only ? shown : ''} />);
    const field = <FormControl size={size} required={required} error={Boolean(error_text)} sx={{ minWidth: 0, width: '100%', ...sx }}>
        <InputLabel htmlFor={id} shrink>{label}</InputLabel>
        {/* the field grows to more lines rather than cut the name off */}
        <OutlinedInput aria-describedby={described_by} id={id} readOnly notched label={label} multiline value={value && !icon_only ? text : ''} placeholder={icon_only ? '' : placeholder ?? choose} title={value && !icon_only ? shown : undefined}
            inputProps={{ role: read_only ? undefined : 'button', 'aria-label': input_aria_label, 'aria-haspopup': read_only ? undefined : 'dialog', 'aria-expanded': read_only ? undefined : Boolean(anchor) }}
            onClick={event => { if (!read_only) setAnchor(event.currentTarget); }}
            onKeyDown={event => { if (!read_only && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); setAnchor(event.currentTarget); } }}
            onContextMenu={event => { if (!read_only && value && clearable) { event.preventDefault(); change(null); } }}
            startAdornment={start_icon ? <InputAdornment position="start">{start_icon}</InputAdornment> : undefined}
            endAdornment={!read_only ? <InputAdornment position="end"><ArrowDropDown fontSize="small" /></InputAdornment> : undefined}
            sx={{ '& textarea': { cursor: read_only ? 'default' : 'pointer', resize: 'none' }, cursor: read_only ? 'default' : 'pointer' }} />
        {value && <Box component="span" id={`${id}-value`} sx={VISUALLY_HIDDEN}>{shown}</Box>}
        {error_text && <FormHelperText id={`${id}-error`}>{error_text}</FormHelperText>}
    </FormControl>;
    return <>
        {icon_only && value ? <Tooltip title={shown} placement="top"><Box sx={{ minWidth: 0 }}>{field}</Box></Tooltip> : field}
        {anchor && <FilterItemPicker anchor={anchor} label={`${choose} for ${input_aria_label}`} title={picker_title} kind={kind} allow_custom={recipe ? props.allow_custom : undefined}
            initial_item={value} item_names={offered}
            search_only_ids={recipe ? props.search_only_ids ?? search_only_context : undefined} detailOf={detailOf}
            allow_fluids={item_props?.allow_fluids} priority={props.kind === 'recipe' ? props.priority : item_props?.priority} locked_names={props.kind === 'recipe' ? props.locked_names ?? no_quality_recipes : item_props?.locked_names} no_quality={item_props?.no_quality}
            clear_label={clear_label ?? (recipe ? 'Clear recipe' : 'Clear item')} hide_clear={hide_clear_when_empty} onClose={close} onApply={item => { change(item); close(); }}
            onClear={value && clearable ? () => { change(null); close(); } : undefined} />}
    </>;
}
