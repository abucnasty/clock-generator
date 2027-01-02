import { decimalInputToken } from '@/utils/numberText';
import { NumberField } from './NumberField';
import Check from '@mui/icons-material/Check';
import Close from '@mui/icons-material/Close';
import DeleteOutline from '@mui/icons-material/DeleteOutlineOutlined';
import Search from '@mui/icons-material/Search';
import { Box, Typography, Popover, TextField, Button, ButtonBase, IconButton, InputAdornment, Tab, Tabs, Tooltip } from '@mui/material';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useGameNames } from '@/hooks/useGameNames';
import { FactorioIcon, ItemIcon } from './FactorioIcon';
import { GameName } from './GameName';
import { QualityPip } from './QualityBadge';
import type { ItemQuality, ItemRef } from 'clock-generator/light';
import { FLUIDS } from '@/utils/fluids';
import { MACHINE_QUALITIES, qualityLabel } from '@/utils/machinePrototype';
import { searchIds } from '@/utils/gameNames';
import { HOLDS_DRAFT, NOT_OF_BUILD } from '@/utils/unfinishedText';
import recipePickerGroups from '@/data/recipePickerGroups.json';
import { insetSlotSx } from './insetSlot';
// Snapshot of the game's category/subgroup order; unfamiliar items are offered under Other, quality variants never.
import itemPickerGroups from '@/data/itemPickerGroups.json';
// The crafting machines as the game groups them: a tab for each group, and a row for each of its subgroups.
import machinePickerGroups from '@/data/machinePickerGroups.json';

interface FilterItemPickerProps {
    anchor: HTMLElement;
    label: string;
    /** Visible heading in place of the default "Choose an item" / "Set the filter". */
    title?: string;
    /** The entry chosen when the picker opens; an item with its quality */
    initial_item?: ItemRef | null;
    initial_quantity?: number;
    quantity_label?: string;
    min_quantity?: number;
    /** The ids offered. An item key with a quality offers its item once: the quality is chosen in the quality row */
    item_names: readonly string[];
    /** A first tab of entries to pick from, each an item with its own quality */
    priority?: { label: string; items: readonly ItemRef[] };
    onClose: () => void;
    /** The entry applied; name-only pickers give normal quality */
    onApply: (item: ItemRef, quantity: number) => void;
    onClear?: () => void;
    clear_label?: string;
    /** Hides the clear button when `onClear` is absent instead of showing a disabled button. */
    hide_clear?: boolean;
    kind?: 'item' | 'recipe' | 'recipe-name' | 'machine';
    search_only_ids?: readonly string[];
    allow_custom?: boolean;
    /** A line under the chosen entry's name (a machine's crafting speed) */
    detailOf?: (id: string) => string | undefined;
    /** Offers the fluids, in a Fluids tab of their own; without it no fluid is offered */
    allow_fluids?: boolean;
    /** Block markers among the ids (no item in a slot), which have no quality */
    locked_names?: readonly string[];
    /** Why no entry has a quality, where none has one (a drill's resource); the quality row stays at normal */
    no_quality?: string;
}

interface PickerGroup { id: string; label: string; icon: string; items: string[]; /** The game's subgroups, one row each */ rows?: string[][] }

const MACHINE_GROUPS: PickerGroup[] = machinePickerGroups.map(group => ({ ...group, items: group.rows.flat() }));
const SUGGESTED = 'suggested';

/** The words of the picker for what it picks */
const WORDS = {
    item: { title: 'Choose an item', cancel: 'Cancel filter editing', search: 'Search items', categories: 'Item categories', none: 'No matching items.', above: 'Choose an item above' },
    recipe: { title: 'Choose a recipe', cancel: 'Cancel recipe selection', search: 'Search recipes', categories: 'Recipe categories', none: 'No matching recipes.', above: 'Choose a recipe above' },
    machine: { title: 'Choose a machine', cancel: 'Cancel machine selection', search: 'Search machines', categories: 'Machine categories', none: 'No matching machines.', above: 'Choose a machine above' },
} as const;

export function FilterItemPicker({ anchor, label, title, initial_item, initial_quantity = 1, quantity_label, min_quantity = 1, item_names, priority, onClose: close, onApply, onClear, clear_label = 'Clear slot', hide_clear = false, kind = 'item', search_only_ids = [], allow_custom = false, detailOf, allow_fluids = false, locked_names = [], no_quality }: FilterItemPickerProps) {
    const { itemLabel, plainItemLabel, recipeLabel } = useGameNames();
    const items = kind === 'item';
    const recipe = kind === 'recipe' || kind === 'recipe-name';
    const with_quality = items || kind === 'recipe';
    const nameOf = recipe ? recipeLabel : itemLabel;
    const labelOf = (entry: ItemRef) => with_quality ? (recipe ? recipeLabel(entry) : itemLabel(entry)) : nameOf(entry.name);
    const group_data: PickerGroup[] = recipe ? recipePickerGroups : kind === 'machine' ? MACHINE_GROUPS : itemPickerGroups;
    const words = WORDS[recipe ? 'recipe' : kind === 'machine' ? 'machine' : 'item'];
    const search_ref = useRef<HTMLInputElement>(null);
    const selected_ref = useRef<HTMLButtonElement>(null);
    const initial_name = initial_item?.name ?? null;
    const [item, setItem] = useState(initial_name);
    const [quality, setQuality] = useState<ItemQuality>(initial_item?.quality ?? 'normal');
    const [quantity, setQuantity] = useState(String(initial_quantity));
    const [query, setQuery] = useState('');
    // a fluid, a block marker and an entry of a list with no quality are normal, whatever the row says
    // a list with no quality is locked before anything is chosen too
    const lockOf = (name: string | null): string | null => no_quality ?? (name === null ? null
        : items && FLUIDS.has(name) ? 'Fluids have no quality'
            : locked_names.includes(name) ? recipe ? 'This recipe has no quality' : 'Block markers have no quality' : null);
    const qualityOf = (name: string | null): ItemQuality => with_quality && lockOf(name) === null ? quality : 'normal';
    const groups = useMemo(() => {
        const saved = !items && initial_name ? [initial_name] : [];
        const named = [...new Set([...saved, ...item_names, ...(items && allow_fluids ? FLUIDS : [])])];
        const offered_names = named.filter(name => !items || allow_fluids || !FLUIDS.has(name));
        const offered = new Set(offered_names);
        const known = new Set(group_data.flatMap(group => group.items));
        const rowsOffered = (group: PickerGroup) => group.rows?.map(row => row.filter(name => offered.has(name))).filter(row => row.length > 0);
        const catalog: PickerGroup[] = group_data.map(group => ({ ...group, rows: rowsOffered(group), items: [...group.items.filter(name => offered.has(name)), ...(group.id === 'other' ? offered_names.filter(name => !known.has(name)) : [])] })).filter(group => group.items.length > 0);
        // a machine the groups do not know (a mod's) is in a group of its own
        const unknown = kind === 'machine' ? offered_names.filter(name => !known.has(name)) : [];
        if (unknown.length > 0) catalog.push({ id: 'other', label: 'Other', icon: unknown[0], items: unknown, rows: [unknown] });
        const suggested = priority?.items.filter(entry => offered.has(entry.name)) ?? [];
        return { offered, catalog, suggested, all: suggested.length ? [{ id: SUGGESTED, label: priority!.label, icon: suggested[0].name, items: [...new Set(suggested.map(entry => entry.name))] }, ...catalog] : catalog };
    }, [item_names, initial_name, priority, group_data, kind, items, allow_fluids]);
    const isSuggested = (entry: ItemRef) => groups.suggested.some(suggested => suggested.name === entry.name && suggested.quality === entry.quality);
    const [category, setCategory] = useState(() => initial_item && isSuggested(initial_item) ? SUGGESTED
        : groups.catalog.find(group => group.items.includes(initial_name ?? ''))?.id ?? groups.all[0]?.id ?? 'other');
    const open_group = groups.all.find(group => group.id === category) ?? groups.all[0];
    const shown_items = useMemo(() => {
        const search = query.trim().toLocaleLowerCase();
        const candidates = search ? [...new Set([...groups.all.flatMap(group => group.items), ...search_only_ids])] : open_group?.items ?? [];
        return search ? searchIds(query, candidates, nameOf) : candidates;
    }, [groups, open_group, nameOf, query, search_only_ids]);
    // the rows of the open group, one for each subgroup the game has; a search or a group without them is one row
    const shown_rows = useMemo(() => {
        const open = query.trim() ? undefined : open_group;
        return open?.rows ?? [shown_items];
    }, [open_group, query, shown_items]);
    // the priority tab lists its entries each at its own quality
    const shown_entries = !query.trim() && open_group?.id === SUGGESTED ? groups.suggested : null;
    useEffect(() => {
        selected_ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [shown_items]);
    // a saved item is chosen only while the list offers it; a recipe or machine tile, a search-only one included, always is
    const chosen: ItemRef | null = item === null || (items && !groups.offered.has(item)) ? null : { name: item, quality: qualityOf(item) };
    const token = decimalInputToken(quantity.trim());
    const count = Number(token);
    const valid_quantity = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(token)
        && Number.isSafeInteger(count) && count >= min_quantity;
    const apply = () => { if (chosen && (!quantity_label || valid_quantity)) onApply(chosen, count); };
    const slotStyles = (open: boolean, width: number | string = 36) => {
        const base = insetSlotSx({ open });
        return [...(Array.isArray(base) ? base : [base]), { width, height: 36 }];
    };
    const tile = (key: string, entry: ItemRef, name: string, pressed: boolean, pick: () => void) => <Tooltip key={key} title={name}>
        <ButtonBase ref={pressed ? selected_ref : undefined} aria-label={name} aria-pressed={pressed} onClick={pick} sx={slotStyles(pressed, '100%')}>
            {with_quality
                ? <ItemIcon item={entry} recipe={recipe} size={28} alt="" fallback={<Typography variant="caption">{(items ? plainItemLabel(entry) : name).slice(0, 2)}</Typography>} />
                : <FactorioIcon name={entry.name} recipe={recipe} size={28} alt="" fallback={<Typography variant="caption">{name.slice(0, 2)}</Typography>} />}
        </ButtonBase>
    </Tooltip>;
    const lock = lockOf(chosen?.name ?? null);
    const not_of_build = anchor.closest('[data-not-of-build]') !== null;
    return (
        <Popover open anchorEl={anchor} onClose={close} transitionDuration={{ enter: 120, exit: 80 }}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }} transformOrigin={{ vertical: 'top', horizontal: 'left' }}
            slotProps={{ paper: { ...(not_of_build ? NOT_OF_BUILD : HOLDS_DRAFT), role: 'dialog', 'aria-label': label, sx: { width: 420, maxWidth: 'calc(100vw - 24px)', maxHeight: 'calc(100dvh - 24px)', overflowY: 'auto' } }, transition: { onEntered: paper => {
                selected_ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                // the user may already be in another field of the picker: their typing stays there
                const focused = document.activeElement;
                if (focused === paper || !paper.contains(focused)) search_ref.current?.focus({ preventScroll: true });
            } } }}>
            <Box sx={{ p: 1.5 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1 }}>
                    <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>{title ?? (items && clear_label !== 'Clear item' ? 'Set the filter' : words.title)}</Typography>
                    <IconButton size="small" aria-label={words.cancel} onClick={close}><Close fontSize="small" /></IconButton>
                </Box>
                <TextField inputRef={search_ref} autoFocus fullWidth size="small" label={words.search} value={query} onChange={event => setQuery(event.target.value)}
                    onKeyDown={event => {
                        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                        if (items) { if (chosen) { event.preventDefault(); apply(); } return; }
                        const name = query.trim() && (shown_items[0] ?? (recipe && allow_custom ? query.trim() : ''));
                        if (name) { event.preventDefault(); onApply({ name, quality: qualityOf(name) }, 1); }
                        else if (with_quality) { event.preventDefault(); apply(); }
                    }}
                    slotProps={{ input: { startAdornment: <InputAdornment position="start"><Search fontSize="small" /></InputAdornment> } }} />
                <Tabs value={query.trim() ? false : open_group?.id ?? false}
                    onChange={(_, value: string) => { setCategory(value); setQuery(''); }} aria-label={words.categories}
                    variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile sx={{ mt: 1, minHeight: 44, borderBottom: 1, borderColor: 'divider' }}>
                    {groups.all.map(group => <Tab key={group.id} value={group.id} aria-label={group.label}
                        label={<Tooltip title={group.label}><Box component="span" sx={{ display: 'flex' }}><FactorioIcon name={group.icon} recipe={recipe} size={28} alt="" /></Box></Tooltip>}
                        sx={{ minWidth: 46, p: 0.75, minHeight: 44 }} />)}
                </Tabs>
                <Typography variant="caption" color="textSecondary" sx={{ display: 'block', mt: 0.75 }}>
                    {query.trim() ? 'Search results across all categories' : open_group?.label}
                </Typography>
                <Box role="group" aria-label={words.title} sx={{ mt: 1.5, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(36px, 1fr))', gap: 0.5, maxHeight: 'min(250px, max(72px, calc(100dvh - 310px)))', overflowY: 'auto', p: 0.5, bgcolor: 'action.hover' }}>
                    {shown_entries
                        ? shown_entries.map((entry, index) => tile(String(index), entry, itemLabel(entry), item === entry.name && quality === entry.quality,
                            () => { setItem(entry.name); setQuality(entry.quality); }))
                        : shown_rows.map((row, index) => <Fragment key={index}>
                            {index > 0 && <Box aria-hidden sx={{ gridColumn: '1 / -1', height: 6 }} />}
                            {row.map(name => {
                                const entry = { name, quality: qualityOf(name) };
                                return tile(name, entry, recipe && with_quality ? labelOf(entry) : nameOf(name), item === name, () => setItem(name));
                            })}
                        </Fragment>)}
                    {shown_items.length === 0 && <Typography variant="body2" sx={{ gridColumn: '1 / -1', p: 1 }}>{words.none}</Typography>}
                </Box>
                {recipe && allow_custom && query.trim() && shown_items.length === 0 && <Button size="small" onClick={() => onApply({ name: query.trim(), quality: qualityOf(query.trim()) }, 1)}>Use recipe ID “{query.trim()}”</Button>}
                {with_quality && <Box sx={{ mt: 1.25 }}>
                    <Typography variant="caption" color="textSecondary" sx={{ display: 'block', mb: 0.5 }}>Quality</Typography>
                    <Box role="radiogroup" aria-label="Quality" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                        {MACHINE_QUALITIES.map(option => {
                            const checked = (chosen?.quality ?? qualityOf(null)) === option;
                            return <Button key={option} size="small" role="radio" aria-checked={checked} disabled={lock !== null && option !== 'normal'}
                                variant={checked ? 'contained' : 'outlined'} color={checked ? 'secondary' : 'inherit'}
                                onClick={() => setQuality(option)} startIcon={<QualityPip quality={option} size={16} />}
                                sx={{ textTransform: 'none', minWidth: 0, px: 1, py: 0.25 }}>{qualityLabel(option)}</Button>;
                        })}
                    </Box>
                    {lock !== null && <Typography variant="caption" color="textSecondary" sx={{ display: 'block', mt: 0.5 }}>{lock}</Typography>}
                </Box>}
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, my: 1.5, minWidth: 0 }}>
                    {chosen && (with_quality ? <ItemIcon item={chosen} recipe={recipe} size={28} alt="" /> : <FactorioIcon name={chosen.name} recipe={recipe} size={28} alt="" />)}
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{chosen ? items ? <GameName id={chosen} with_quality_pip /> : labelOf(chosen) : words.above}</Typography>
                        {item && detailOf?.(item) && <Typography variant="caption" color="textSecondary" sx={{ display: 'block' }}>{detailOf(item)}</Typography>}
                    </Box>
                    {quantity_label && <NumberField label={quantity_label} size="small" draft={{ text: quantity, onChange: setQuantity }}
                        error={!valid_quantity} helper_text={!valid_quantity ? `Whole number, at least ${min_quantity}` : undefined}
                        min={min_quantity} inputMode="numeric" sx={{ width: 120, flexShrink: 0 }}
                        onEnter={apply} />}
                </Box>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1 }}>
                    {(kind === 'machine' || hide_clear) && !onClear ? <span /> : <Button color="inherit" startIcon={<DeleteOutline />} disabled={!onClear}
                        onClick={onClear}>{clear_label}</Button>}
                    <Button variant="contained" color="secondary" startIcon={<Check />} onClick={apply} disabled={!chosen || !valid_quantity}>Apply</Button>
                </Box>
            </Box>
        </Popover>
    );
}
