import { ArrowDropDown } from '@mui/icons-material';
import { Box, Button, FormControl, FormHelperText, IconButton, InputAdornment, InputLabel, OutlinedInput, Tooltip, Typography } from '@mui/material';
import { VISUALLY_HIDDEN } from '../utils/visuallyHidden';
import { useContext, useId, useState, type ReactNode } from 'react';
import { NoQualityRecipesContext, SearchOnlyRecipesContext, useGameNames } from '../hooks/useGameNames';
import { sameItem, type ItemRef, type RecipeRef } from 'clock-generator/light';
import { FactorioIcon } from './FactorioIcon';
import { FilterItemPicker } from './FilterItemPicker';
import { ItemIcon } from './ItemIcon';
import { SUGGESTION_LIMIT } from '../utils/itemSuggestions';

const itemKey = (item: ItemRef) => `${item.name}:${item.quality}`;

/**
 * The first eight suggested items, each applied immediately at its offered quality. `labelled` names each with its icon,
 * quality pip and full name, in the column `columns` gives it (so the same item lines up across rows), with its state in words.
 */
export function ItemPickerSuggestions({ options, value, onChange, labelFor = label => label, labelled = false, columns, inferred, conflict }: {
    options: readonly ItemRef[];
    value: ItemRef | null | undefined;
    onChange: (item: ItemRef) => void;
    labelFor?: (itemLabel: string) => string;
    /** Names each suggestion in a row of its own group, rather than an icon alone */
    labelled?: boolean;
    /** The order of the columns the labelled suggestions take, shared by the rows that line up; the options' own order by default */
    columns?: readonly ItemRef[];
    /** The item the import infers for the field, marked as inferred; no answer is written for it */
    inferred?: ItemRef | null;
    /** The item that conflicts with what feeds the lane */
    conflict?: ItemRef | null;
}) {
    const { itemLabel } = useGameNames();
    const shown = options.slice(0, SUGGESTION_LIMIT);
    if (!labelled) {
        return shown.map(item => {
            const selected = sameItem(value, item);
            return <IconButton key={itemKey(item)} size="small" aria-label={labelFor(itemLabel(item))} aria-pressed={selected}
                onClick={() => onChange(item)} sx={selected ? { outline: '2px solid', outlineColor: 'secondary.main' } : undefined}>
                <ItemIcon item={item} size={20} alt="" />
            </IconButton>;
        });
    }
    if (shown.length === 0) return null;
    const order = columns ?? shown;
    const columnOf = (item: ItemRef) => {
        const at = order.findIndex(candidate => sameItem(candidate, item));
        return at < 0 ? undefined : at + 1;
    };
    const more = options.length - shown.length;
    return <Box role="group" aria-label={labelFor('Suggested items')} sx={{ display: 'grid', gridAutoFlow: 'row dense', gridTemplateColumns: `repeat(${Math.max(order.length, 1)}, minmax(0, max-content))`, gap: 0.5, alignItems: 'center' }}>
        {shown.map(item => {
            const selected = sameItem(value, item);
            const states = [selected ? 'selected' : null, sameItem(inferred, item) ? 'inferred' : null, sameItem(conflict, item) ? 'conflicts with its feed' : null].filter(Boolean);
            const column = columnOf(item);
            return <Button key={itemKey(item)} size="small" variant={selected ? 'contained' : 'outlined'} color={sameItem(conflict, item) ? 'error' : 'inherit'}
                aria-label={[labelFor(itemLabel(item)), ...states].join(', ')} aria-pressed={selected} data-column={column}
                onClick={() => onChange(item)} startIcon={<ItemIcon item={item} size={20} alt="" />}
                sx={{ gridColumn: column, justifyContent: 'flex-start', textTransform: 'none', ...(sameItem(inferred, item) && { borderStyle: 'dashed' }) }}>
                {itemLabel(item.name)}
            </Button>;
        })}
        {more > 0 && <Typography variant="caption" color="text.secondary" sx={{ gridColumn: '1 / -1' }}>{more} more in Another item</Typography>}
    </Box>;
}

/** What the field and its picker say for what they pick */
const CHOOSE = { item: 'Choose an item', fluid: 'Choose an item or fluid', recipe: 'Choose a recipe', machine: 'Choose a machine' } as const;

interface FieldProps {
    label: string;
    inputAriaLabel: string;
    options: readonly string[];
    readOnly?: boolean;
    /** What the empty field says, in place of the "Choose …" prompt (a read-only lane: "No item") */
    placeholder?: string;
    inputId?: string;
    required?: boolean;
    errorText?: string;
    sx?: object;
    size?: 'small' | 'medium';
    /** Shows the icon alone, with the name in a tooltip */
    iconOnly?: boolean;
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
    allowFluids?: boolean;
    /** A first tab of entries, each at its own quality */
    priority?: { label: string; items: readonly ItemRef[] };
    /** Right-click and Clear item empty the field; true by default */
    clearable?: boolean;
    /** Block markers among the options, which have no quality */
    lockedNames?: readonly string[];
    /** Why no option has a quality, where none has one */
    noQuality?: string;
}

/** A machine's recipe with its quality. */
interface RecipeFieldProps extends FieldProps {
    kind: 'recipe';
    value: RecipeRef | null;
    onChange: (value: RecipeRef | null) => void;
    allowCustom?: boolean;
    searchOnlyIds?: readonly string[];
    lockedNames?: readonly string[];
}

/** A research recipe or a machine by its id */
interface NameFieldProps extends FieldProps {
    kind: 'recipe-name' | 'machine';
    value: string | null;
    onChange: (value: string | null) => void;
    allowCustom?: boolean;
    /** Recipes a typed search finds beyond the options, in place of the page's */
    searchOnlyIds?: readonly string[];
}

function picksName(props: ItemFieldProps | RecipeFieldProps | NameFieldProps): props is NameFieldProps {
    return props.kind === 'recipe-name' || props.kind === 'machine';
}

/** An inline field that opens the shared category picker: an item with its quality, a recipe or a machine. */
export function ItemPickerField(props: ItemFieldProps | RecipeFieldProps | NameFieldProps) {
    const { label, inputAriaLabel, options, readOnly = false, placeholder, inputId, required, errorText, sx, size = 'small', iconOnly = false, icon, detailOf } = props;
    const generatedId = useId();
    const id = inputId ?? generatedId;
    const { itemLabel, recipeLabel } = useGameNames();
    const searchOnlyContext = useContext(SearchOnlyRecipesContext);
    const noQualityRecipes = useContext(NoQualityRecipesContext);
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const close = () => setAnchor(null);
    const kind = props.kind ?? 'item';
    const recipe = props.kind === 'recipe' || props.kind === 'recipe-name';
    const named = picksName(props);
    const itemProps = props.kind === undefined || props.kind === 'item' ? props : undefined;
    const value: ItemRef | null = named
        ? props.value ? { name: props.value, quality: 'normal' } : null
        : props.value;
    const choose = CHOOSE[recipe ? 'recipe' : kind === 'machine' ? 'machine' : itemProps?.allowFluids ? 'fluid' : 'item'];
    // the tooltip and screen reader include the quality that the field shows as a pip
    const shown = value === null ? '' : recipe ? recipeLabel(value) : itemLabel(value);
    const text = value === null ? '' : recipe ? recipeLabel(value.name) : itemLabel(value.name);
    // the whole name with its quality describes the control, in an icon-only field too, whose text is empty
    const describedBy = [value ? `${id}-value` : null, errorText ? `${id}-error` : null].filter(Boolean).join(' ') || undefined;
    const clearable = kind !== 'machine' && (itemProps?.clearable ?? true);
    const offered = kind !== 'item' && value && !options.includes(value.name) ? [value.name, ...options] : options;
    const change = (next: ItemRef | null) => {
        if (picksName(props)) props.onChange(next?.name ?? null);
        else props.onChange(next);
    };
    const startIcon = value === null ? null : icon ?? (named ? <FactorioIcon name={value.name} recipe={recipe} size={20} alt="" />
        : <ItemIcon item={value} recipe={recipe} size={20} alt={iconOnly ? shown : ''} />);
    const field = <FormControl size={size} required={required} error={Boolean(errorText)} sx={{ minWidth: 0, width: '100%', ...sx }}>
        <InputLabel htmlFor={id} shrink>{label}</InputLabel>
        {/* the field grows to more lines rather than cut the name off */}
        <OutlinedInput aria-describedby={describedBy} id={id} readOnly notched label={label} multiline value={value && !iconOnly ? text : ''} placeholder={iconOnly ? '' : placeholder ?? choose} title={value && !iconOnly ? shown : undefined}
            inputProps={{ role: readOnly ? undefined : 'button', 'aria-label': inputAriaLabel, 'aria-haspopup': readOnly ? undefined : 'dialog', 'aria-expanded': readOnly ? undefined : Boolean(anchor) }}
            onClick={event => { if (!readOnly) setAnchor(event.currentTarget); }}
            onKeyDown={event => { if (!readOnly && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); setAnchor(event.currentTarget); } }}
            onContextMenu={event => { if (!readOnly && value && clearable) { event.preventDefault(); change(null); } }}
            startAdornment={startIcon ? <InputAdornment position="start">{startIcon}</InputAdornment> : undefined}
            endAdornment={!readOnly ? <InputAdornment position="end"><ArrowDropDown fontSize="small" /></InputAdornment> : undefined}
            sx={{ '& textarea': { cursor: readOnly ? 'default' : 'pointer', resize: 'none' }, cursor: readOnly ? 'default' : 'pointer' }} />
        {value && <Box component="span" id={`${id}-value`} sx={VISUALLY_HIDDEN}>{shown}</Box>}
        {errorText && <FormHelperText id={`${id}-error`}>{errorText}</FormHelperText>}
    </FormControl>;
    return <>
        {iconOnly && value ? <Tooltip title={shown} placement="top"><Box sx={{ minWidth: 0 }}>{field}</Box></Tooltip> : field}
        {anchor && <FilterItemPicker anchor={anchor} label={`${choose} for ${inputAriaLabel}`} kind={kind} allowCustom={recipe ? props.allowCustom : undefined}
            initialItem={value} itemNames={offered}
            searchOnlyIds={recipe ? props.searchOnlyIds ?? searchOnlyContext : undefined} detailOf={detailOf}
            allowFluids={itemProps?.allowFluids} priority={itemProps?.priority} lockedNames={props.kind === 'recipe' ? props.lockedNames ?? noQualityRecipes : itemProps?.lockedNames} noQuality={itemProps?.noQuality}
            clearLabel={recipe ? 'Clear recipe' : 'Clear item'} onClose={close} onApply={item => { change(item); close(); }}
            onClear={value && clearable ? () => { change(null); close(); } : undefined} />}
    </>;
}
