import { ArrowDropDown } from '@mui/icons-material';
import { Box, FormControl, FormHelperText, IconButton, InputAdornment, InputLabel, OutlinedInput, Tooltip } from '@mui/material';
import { VISUALLY_HIDDEN } from '../utils/visuallyHidden';
import { useContext, useId, useState, type ReactNode } from 'react';
import { SearchOnlyRecipesContext, useGameNames } from '../hooks/useGameNames';
import { keyOfRef, refOfKey, type ItemRef } from '../utils/itemBridge';
import { FactorioIcon } from './FactorioIcon';
import { FilterItemPicker } from './FilterItemPicker';
import { ItemIcon } from './ItemIcon';

/** The first eight suggested items, each applied immediately at its offered quality. */
export function ItemPickerSuggestions({ options, value, onChange, labelFor = label => label }: {
    options: readonly string[];
    value: string | null | undefined;
    onChange: (key: string) => void;
    labelFor?: (itemLabel: string) => string;
}) {
    const { itemLabel } = useGameNames();
    return options.slice(0, 8).map(key => {
        const item = refOfKey(key);
        if (item === null) return null;
        const selected = value === key;
        return <IconButton key={key} size="small" aria-label={labelFor(itemLabel(key))} aria-pressed={selected}
            onClick={() => onChange(key)} sx={selected ? { outline: '2px solid', outlineColor: 'secondary.main' } : undefined}>
            <ItemIcon item={item} size={20} alt="" />
        </IconButton>;
    });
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

/** A recipe or a machine by its id */
interface NameFieldProps extends FieldProps {
    kind: 'recipe' | 'machine';
    value: string | null;
    onChange: (value: string | null) => void;
    allowCustom?: boolean;
    /** Recipes a typed search finds beyond the options, in place of the page's */
    searchOnlyIds?: readonly string[];
}

/** An inline field that opens the shared category picker: an item with its quality, a recipe or a machine. */
export function ItemPickerField(props: ItemFieldProps | NameFieldProps) {
    const { label, inputAriaLabel, options, readOnly = false, placeholder, inputId, required, errorText, sx, size = 'small', iconOnly = false, icon, detailOf } = props;
    const generatedId = useId();
    const id = inputId ?? generatedId;
    const { itemLabel, recipeLabel } = useGameNames();
    const searchOnlyContext = useContext(SearchOnlyRecipesContext);
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const close = () => setAnchor(null);
    const named = props.kind === 'recipe' || props.kind === 'machine' ? props : null;
    const itemProps = named === null ? props as ItemFieldProps : null;
    // the entry as the picker holds it: a recipe or a machine at normal quality
    const value: ItemRef | null = named ? named.value ? { name: named.value, quality: 'normal' } : null : itemProps!.value;
    const choose = named ? CHOOSE[named.kind] : itemProps!.allowFluids ? CHOOSE.fluid : CHOOSE.item;
    // the entry's whole name, with its quality ("Uncommon iron ore"): the tooltip and what a screen reader says
    const shown = value === null ? '' : named?.kind === 'recipe' ? recipeLabel(value.name) : named ? itemLabel(value.name) : itemLabel(keyOfRef(value));
    // the name the field shows after the icon, whose pip gives the quality ("Iron ore")
    const text = value === null ? '' : named ? shown : itemLabel(value.name);
    // the whole name with its quality describes the control, in an icon-only field too, whose text is empty
    const describedBy = [value ? `${id}-value` : null, errorText ? `${id}-error` : null].filter(Boolean).join(' ') || undefined;
    const clearable = named ? named.kind !== 'machine' : itemProps!.clearable ?? true;
    const offered = named && named.value && !options.includes(named.value) ? [named.value, ...options] : options;
    const change = (next: ItemRef | null) => { if (named) named.onChange(next?.name ?? null); else itemProps!.onChange(next); };
    const startIcon = value === null ? null : icon ?? (named ? <FactorioIcon name={value.name} recipe={named.kind === 'recipe'} size={20} alt="" />
        : <ItemIcon item={value} size={20} alt={iconOnly ? shown : ''} />);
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
        {anchor && <FilterItemPicker anchor={anchor} label={`${choose} for ${inputAriaLabel}`} kind={named?.kind ?? 'item'} allowCustom={named?.allowCustom}
            initialItem={value} itemNames={offered}
            searchOnlyIds={named?.kind === 'recipe' ? named.searchOnlyIds ?? searchOnlyContext : undefined} detailOf={detailOf}
            allowFluids={itemProps?.allowFluids} priority={itemProps?.priority} lockedNames={itemProps?.lockedNames} noQuality={itemProps?.noQuality}
            clearLabel={named?.kind === 'recipe' ? 'Clear recipe' : 'Clear item'} onClose={close} onApply={item => { change(item); close(); }}
            onClear={value && clearable ? () => { change(null); close(); } : undefined} />}
    </>;
}
