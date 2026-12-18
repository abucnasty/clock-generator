import { Autocomplete, Box, Button, ButtonGroup, TextField, Typography, type SxProps, type Theme } from '@mui/material';
import { Check } from '@mui/icons-material';
import { useId, useRef, useState, type ReactNode } from 'react';
import { useGameNames } from '../hooks/useGameNames';
import { ENTITY_TYPE_LABELS, entitySelectorKey, entitySelectorDetail, searchEntityOptions, type EntitySelectorOption } from '../utils/entitySelector';
import { ContentIcons, RouteBadge } from './RouteIdentity';

/** The inline list variant: each entity's status, the Open and All filters with their counts, and a fixed row height */
interface EntityListOptions<T extends EntitySelectorOption, S extends string> {
    /** The status of each entity; `open` is what the Open filter keeps */
    status: (option: T) => S | 'open';
    /** The words of each status, shown on its row */
    statusText: Record<S | 'open', string>;
    /** The height of the list in pixels; only the rows in view (and a few more) are mounted */
    height?: number;
    rowHeight?: number;
}

const OVERSCAN = 4;

/**
 * The list variant: a search box, Open and All filters and a list of fixed-height rows of which only those in view are
 * mounted. The current entity stays under Open while its last open field settles, until another one is chosen.
 */
function EntityList<T extends EntitySelectorOption, S extends string>({ options, value, onChange, label, list, sx }: {
    options: readonly T[]; value: T | null | undefined; onChange(option: T): void; label: string; list: EntityListOptions<T, S>; sx?: SxProps<Theme>;
}) {
    const { itemLabel, plainItemLabel } = useGameNames();
    const { status, statusText, height = 360, rowHeight = 48 } = list;
    const id = useId();
    const listRef = useRef<HTMLDivElement>(null);
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState<'open' | 'all'>('all');
    const [scrollTop, setScrollTop] = useState(0);
    const [active, setActive] = useState<number | null>(null);
    const openCount = options.filter(option => status(option) === 'open').length;
    const current = value ? entitySelectorKey(value) : null;
    const filtered = filter === 'all' ? options : options.filter(option => status(option) === 'open' || entitySelectorKey(option) === current);
    const rows = searchEntityOptions(filtered, query, itemLabel);
    const activeAt = active === null ? null : Math.min(active, rows.length - 1);
    const first = Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN);
    const last = Math.min(rows.length, Math.ceil((scrollTop + height) / rowHeight) + OVERSCAN);
    // the active row stays mounted, so the list's active descendant always exists
    const mounted = [...new Set([...Array.from({ length: Math.max(0, last - first) }, (_, at) => first + at), ...(activeAt !== null && activeAt >= 0 ? [activeAt] : [])])];
    const scrollTo = (top: number) => {
        if (listRef.current) listRef.current.scrollTop = top;
        setScrollTop(top);
    };
    // a new filter or search starts at the top, the element's own scroll too
    const restart = () => { setActive(null); scrollTo(0); };
    const moveTo = (at: number) => {
        if (rows.length === 0) return;
        const next = Math.max(0, Math.min(rows.length - 1, at));
        setActive(next);
        const top = next * rowHeight;
        if (top < scrollTop) scrollTo(top);
        else if (top + rowHeight > scrollTop + height) scrollTo(top + rowHeight - height);
    };
    const rowId = (at: number) => `${id}-row-${at}`;
    const filterButton = (which: 'open' | 'all', count: number) => <Button aria-pressed={filter === which} variant={filter === which ? 'contained' : 'outlined'}
        onClick={() => { setFilter(which); restart(); }}>{which === 'open' ? statusText.open : 'All'} {count}</Button>;
    return <Box sx={[{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }, ...(Array.isArray(sx) ? sx : [sx])]}>
        <TextField size="small" type="search" label="Search" value={query} onChange={event => { setQuery(event.target.value); restart(); }}
            slotProps={{ htmlInput: { 'aria-label': `Search ${label}` } }} />
        <ButtonGroup size="small" aria-label={`Filter ${label}`}>{filterButton('open', openCount)}{filterButton('all', options.length)}</ButtonGroup>
        <Box ref={listRef} role="listbox" aria-label={label} tabIndex={0} aria-activedescendant={activeAt !== null && activeAt >= 0 ? rowId(activeAt) : undefined}
            onScroll={event => setScrollTop(event.currentTarget.scrollTop)}
            onKeyDown={event => {
                const page = Math.max(1, Math.floor(height / rowHeight));
                const moves: Record<string, number> = { ArrowDown: (activeAt ?? -1) + 1, ArrowUp: (activeAt ?? 1) - 1, Home: 0, End: rows.length - 1,
                    PageDown: (activeAt ?? 0) + page, PageUp: (activeAt ?? 0) - page };
                if (event.key in moves) { event.preventDefault(); moveTo(moves[event.key]); }
                else if ((event.key === 'Enter' || event.key === ' ') && activeAt !== null && rows[activeAt] !== undefined) { event.preventDefault(); onChange(rows[activeAt]); }
            }}
            sx={{ height, overflowY: 'auto', position: 'relative', border: 1, borderColor: 'divider', borderRadius: 1, '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' } }}>
            {rows.length === 0 && <Typography variant="body2" color="text.secondary" sx={{ p: 1 }}>No matching entities</Typography>}
            <Box sx={{ height: rows.length * rowHeight, position: 'relative' }}>
                {mounted.map(at => {
                    const option = rows[at];
                    const key = entitySelectorKey(option);
                    const detail = entitySelectorDetail(option, plainItemLabel);
                    return <Box key={key} id={rowId(at)} role="option" aria-selected={key === current} onClick={() => { setActive(at); onChange(option); }}
                        sx={{ position: 'absolute', top: at * rowHeight, left: 0, right: 0, height: rowHeight, display: 'flex', alignItems: 'center', gap: 1, px: 1, cursor: 'pointer',
                            bgcolor: key === current ? 'action.selected' : at === activeAt ? 'action.focus' : undefined, '&:hover': { bgcolor: 'action.hover' } }}>
                        <RouteBadge option={option} />
                        <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
                            <Typography variant="body2" noWrap>{option.label} </Typography>
                            {detail && <Typography variant="caption" color="text.secondary" noWrap>{detail}</Typography>}
                        </Box>
                        <Typography variant="caption">{statusText[status(option)]}</Typography>
                    </Box>;
                })}
            </Box>
        </Box>
    </Box>;
}

/** One searchable picker and identity for route endpoints and timeline inspection; with `list`, an inline list to find an entity in. */
export function EntitySelector<T extends EntitySelectorOption, S extends string = never>(props: Parameters<typeof SelectorField<T>>[0] & { list?: EntityListOptions<T, S> }) {
    const { list, ...field } = props;
    if (list !== undefined) return <EntityList options={field.options} value={field.value} onChange={field.onChange} label={field.label} list={list} sx={field.sx} />;
    return <SelectorField {...field} />;
}

function SelectorField<T extends EntitySelectorOption>({ options, value, onChange, id, label, ariaLabel = label, helperText, error = false, readOnly = false, rowFirst = false, showContentIcons = true, compactValue = false, disabledReason, namedChoice, sx }: {
    options: readonly T[]; value: T | null | undefined; onChange(option: T): void;
    id?: string; label: string; ariaLabel?: string; helperText?: ReactNode; error?: boolean; readOnly?: boolean; rowFirst?: boolean;
    /** Dense route rows already show their item filters alongside the endpoints. */
    showContentIcons?: boolean;
    /** Show the entity name with recipe/item icons instead of a long selected description. */
    compactValue?: boolean;
    /** Why an option cannot be picked now, shown in its place of the item list; none when it can */
    disabledReason?: (option: T) => string | undefined;
    /** A choice that does not refer to any entity, such as a machine's own output. */
    namedChoice?: { label: string; selected: boolean; onSelect: () => void };
    sx?: SxProps<Theme>;
}) {
    const { itemLabel, plainItemLabel } = useGameNames();
    const [search, setSearch] = useState<string>();
    const fieldLabel = (option: T, label: typeof itemLabel) => {
        const detail = option.belt ? undefined : entitySelectorDetail(option, label);
        return detail ? `${option.label} - ${detail}` : option.label;
    };
    const title = value ? [fieldLabel(value, itemLabel), value.belt?.lanes.map((lane, i) => `Lane ${i + 1}: ${lane.ingredient ? itemLabel(lane.ingredient) : 'empty'}`).join(' · ')].filter(Boolean).join(' — ') : undefined;
    const choiceLabel = (option: T | NonNullable<typeof namedChoice>) => 'type' in option ? fieldLabel(option, plainItemLabel) : option.label;
    const choiceKey = (option: T | NonNullable<typeof namedChoice>) => 'type' in option ? entitySelectorKey(option) : 'named-choice';
    return <Autocomplete<T | NonNullable<typeof namedChoice>, false, boolean> id={id} size="small" sx={sx}
        options={namedChoice ? [namedChoice, ...options] : [...options]} value={namedChoice?.selected ? namedChoice : value ?? null} readOnly={readOnly}
        onClose={() => setSearch(undefined)}
        inputValue={search ?? (namedChoice?.selected ? namedChoice.label : value ? compactValue ? value.label : fieldLabel(value, plainItemLabel) : '')}
        onInputChange={(_, text, reason) => setSearch(reason === 'input' ? text : undefined)}
        onChange={(_, option) => {
            if (option && 'type' in option) onChange(option);
            else option?.onSelect();
            setSearch(undefined);
        }}
        getOptionLabel={choiceLabel} getOptionKey={choiceKey}
        groupBy={option => 'type' in option ? ENTITY_TYPE_LABELS[option.type] : ''}
        filterOptions={choices => {
            const query = search ?? '';
            const matching = searchEntityOptions(choices.filter((option): option is T => 'type' in option), query, itemLabel);
            return namedChoice && namedChoice.label.toLowerCase().includes(query.trim().toLowerCase()) ? [namedChoice, ...matching] : matching;
        }}
        isOptionEqualToValue={(a, b) => choiceKey(a) === choiceKey(b)}
        getOptionDisabled={disabledReason && (option => 'type' in option && disabledReason(option) !== undefined)}
        autoHighlight disableClearable data-row-first={rowFirst ? '' : undefined}
        noOptionsText="No matching entities"
        slotProps={{ popper: { role: 'region', 'aria-label': `${label} options` } }}
        renderInput={params => <TextField {...params} label={label} title={title} error={error} helperText={helperText}
            slotProps={{ htmlInput: { ...params.inputProps, 'aria-label': ariaLabel, 'aria-description': title }, input: { ...params.InputProps,
                startAdornment: value ? <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, ml: 1 }}><RouteBadge option={value} />{showContentIcons && <ContentIcons option={value} maxIcons={compactValue ? 5 : 2} />}</Box> : undefined,
            } }} />}
        renderOption={(props, option, { selected }) => {
            const { key, ...rest } = props;
            if (!('type' in option)) {
                return <Box component="li" key={key} {...rest}>
                    <Typography variant="body2" sx={{ flex: 1 }}>{option.label}</Typography>
                    {selected && <Check aria-hidden sx={{ fontSize: 18, color: 'text.secondary' }} />}
                </Box>;
            }
            const disabled = disabledReason?.(option);
            const detail = disabled ?? entitySelectorDetail(option, itemLabel) ?? 'No items';
            const visibleDetail = disabled ?? entitySelectorDetail(option, plainItemLabel) ?? 'No items';
            return <Box component="li" key={key} {...rest} aria-label={detail === visibleDetail ? undefined : `${option.label} ${detail}`} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <RouteBadge option={option} />
                <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                    <Typography variant="body2">{option.label}</Typography>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}><ContentIcons option={option} size={16} />
                        <Typography variant="caption" color="text.secondary" title={detail}>{visibleDetail}</Typography></Box>
                </Box>
                {selected && <Check aria-hidden sx={{ fontSize: 18, color: 'text.secondary', flexShrink: 0 }} />}
            </Box>;
        }} />;
}
