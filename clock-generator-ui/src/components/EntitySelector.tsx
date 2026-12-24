import { Autocomplete, Box, Button, ButtonGroup, TextField, Typography, type SxProps, type Theme } from '@mui/material';
import Check from '@mui/icons-material/Check';
import { useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { useGameNames } from '../hooks/useGameNames';
import { ENTITY_TYPE_LABELS, entitySelectorKey, entitySelectorDetail, searchEntityOptions, type EntitySelectorOption } from '../utils/entitySelector';
import { ContentIcons, RouteBadge } from './RouteIdentity';

/** The inline list variant: each entity's status, the Open and All filters with their counts, and a fixed row height */
interface EntityListOptions<T extends EntitySelectorOption, S extends string> {
    /** The status of each entity; `open` is what the Open filter keeps */
    status: (option: T) => S | 'open';
    /** The words of each status, shown on its row */
    status_text: Record<S | 'open', string>;
    /** The height of the list in pixels; only the rows in view (and a few more) are mounted */
    height?: number;
    row_height?: number;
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
    const { status, status_text, height = 360, row_height = 48 } = list;
    const id = useId();
    const list_ref = useRef<HTMLDivElement>(null);
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState<'open' | 'all'>('all');
    const [scroll_top, setScrollTop] = useState(0);
    const [active, setActive] = useState<number | null>(null);
    const open_count = options.filter(option => status(option) === 'open').length;
    const current = value ? entitySelectorKey(value) : null;
    const filtered = filter === 'all' ? options : options.filter(option => status(option) === 'open' || entitySelectorKey(option) === current);
    const rows = searchEntityOptions(filtered, query, itemLabel);
    const active_at = active === null ? null : Math.min(active, rows.length - 1);
    const first = Math.max(0, Math.floor(scroll_top / row_height) - OVERSCAN);
    const last = Math.min(rows.length, Math.ceil((scroll_top + height) / row_height) + OVERSCAN);
    // the active row stays mounted, so the list's active descendant always exists
    const mounted = [...new Set([...Array.from({ length: Math.max(0, last - first) }, (_, at) => first + at), ...(active_at !== null && active_at >= 0 ? [active_at] : [])])];
    const scrollTo = (top: number) => {
        if (list_ref.current) list_ref.current.scrollTop = top;
        setScrollTop(top);
    };
    // a new filter or search starts at the top, the element's own scroll too
    const restart = () => { setActive(null); scrollTo(0); };
    const moveTo = (at: number) => {
        if (rows.length === 0) return;
        const next = Math.max(0, Math.min(rows.length - 1, at));
        setActive(next);
        const top = next * row_height;
        if (top < scroll_top) scrollTo(top);
        else if (top + row_height > scroll_top + height) scrollTo(top + row_height - height);
    };
    const rowId = (at: number) => `${id}-row-${at}`;
    const filterButton = (which: 'open' | 'all', count: number) => <Button aria-pressed={filter === which} variant={filter === which ? 'contained' : 'outlined'}
        onClick={() => { setFilter(which); restart(); }}>{which === 'open' ? status_text.open : 'All'} {count}</Button>;
    return <Box sx={[{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }, ...(Array.isArray(sx) ? sx : [sx])]}>
        <TextField size="small" type="search" label="Search" value={query} onChange={event => { setQuery(event.target.value); restart(); }}
            slotProps={{ htmlInput: { 'aria-label': `Search ${label}` } }} />
        <ButtonGroup size="small" aria-label={`Filter ${label}`}>{filterButton('open', open_count)}{filterButton('all', options.length)}</ButtonGroup>
        <Box ref={list_ref} role="listbox" aria-label={label} tabIndex={0} aria-activedescendant={active_at !== null && active_at >= 0 ? rowId(active_at) : undefined}
            onScroll={event => setScrollTop(event.currentTarget.scrollTop)}
            onKeyDown={event => {
                const page = Math.max(1, Math.floor(height / row_height));
                const moves: Record<string, number> = { ArrowDown: (active_at ?? -1) + 1, ArrowUp: (active_at ?? 1) - 1, Home: 0, End: rows.length - 1,
                    PageDown: (active_at ?? 0) + page, PageUp: (active_at ?? 0) - page };
                if (event.key in moves) { event.preventDefault(); moveTo(moves[event.key]); }
                else if ((event.key === 'Enter' || event.key === ' ') && active_at !== null && rows[active_at] !== undefined) { event.preventDefault(); onChange(rows[active_at]); }
            }}
            sx={{ height, overflowY: 'auto', position: 'relative', border: 1, borderColor: 'divider', borderRadius: 1, '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' } }}>
            {rows.length === 0 && <Typography variant="body2" color="textSecondary" sx={{ p: 1 }}>No matching entities</Typography>}
            <Box sx={{ height: rows.length * row_height, position: 'relative' }}>
                {mounted.map(at => {
                    const option = rows[at];
                    const key = entitySelectorKey(option);
                    const detail = entitySelectorDetail(option, plainItemLabel);
                    return <Box key={key} id={rowId(at)} role="option" aria-selected={key === current} onClick={() => { setActive(at); onChange(option); }}
                        sx={{ position: 'absolute', top: at * row_height, left: 0, right: 0, height: row_height, display: 'flex', alignItems: 'center', gap: 1, px: 1, cursor: 'pointer',
                            bgcolor: key === current ? 'action.selected' : at === active_at ? 'action.focus' : undefined, '&:hover': { bgcolor: 'action.hover' } }}>
                        <RouteBadge option={option} />
                        <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
                            <Typography variant="body2" noWrap>{option.label} </Typography>
                            {detail && <Typography variant="caption" color="textSecondary" noWrap>{detail}</Typography>}
                        </Box>
                        <Typography variant="caption">{status_text[status(option)]}</Typography>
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

function SelectorField<T extends EntitySelectorOption>({ options, value, onChange, id, label, aria_label = label, helper_text, error = false, read_only = false, row_first = false, input_ref, show_content_icons = true, compact_value = false, disabledReason, named_choice, sx }: {
    options: readonly T[]; value: T | null | undefined; onChange(option: T): void;
    id?: string; label: string; aria_label?: string; helper_text?: ReactNode; error?: boolean; read_only?: boolean; row_first?: boolean; input_ref?: Ref<HTMLInputElement>;
    /** Dense route rows already show their item filters alongside the endpoints. */
    show_content_icons?: boolean;
    /** Show the entity name with recipe/item icons instead of a long selected description. */
    compact_value?: boolean;
    /** Why an option cannot be picked now, shown in its place of the item list; none when it can */
    disabledReason?: (option: T) => string | undefined;
    /** A choice that does not refer to any entity, such as a machine's own output. */
    named_choice?: { label: string; selected: boolean; onSelect: () => void };
    sx?: SxProps<Theme>;
}) {
    const { itemLabel, plainItemLabel } = useGameNames();
    const [search, setSearch] = useState<string>();
    const fieldLabel = (option: T, label: typeof itemLabel) => {
        const detail = option.belt ? undefined : entitySelectorDetail(option, label);
        return detail ? `${option.label} - ${detail}` : option.label;
    };
    const title = value ? [fieldLabel(value, itemLabel), value.belt?.lanes.map((lane, i) => `Lane ${i + 1}: ${lane.ingredient ? itemLabel(lane.ingredient) : 'empty'}`).join(' · ')].filter(Boolean).join(' — ') : undefined;
    const choiceLabel = (option: T | NonNullable<typeof named_choice>) => 'type' in option ? fieldLabel(option, plainItemLabel) : option.label;
    const choiceKey = (option: T | NonNullable<typeof named_choice>) => 'type' in option ? entitySelectorKey(option) : 'named-choice';
    return <Autocomplete<T | NonNullable<typeof named_choice>, false, boolean> id={id} size="small" sx={sx}
        options={named_choice ? [named_choice, ...options] : [...options]} value={named_choice?.selected ? named_choice : value ?? null} readOnly={read_only}
        onClose={() => setSearch(undefined)}
        inputValue={search ?? (named_choice?.selected ? named_choice.label : value ? compact_value ? value.label : fieldLabel(value, plainItemLabel) : '')}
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
            return named_choice && named_choice.label.toLowerCase().includes(query.trim().toLowerCase()) ? [named_choice, ...matching] : matching;
        }}
        isOptionEqualToValue={(a, b) => choiceKey(a) === choiceKey(b)}
        getOptionDisabled={disabledReason && (option => 'type' in option && disabledReason(option) !== undefined)}
        autoHighlight disableClearable data-row-first={row_first ? '' : undefined}
        noOptionsText="No matching entities"
        slotProps={{ popper: { role: 'region', 'aria-label': `${label} options` } }}
        renderInput={params => <TextField {...params} inputRef={input_ref} label={label} title={title} error={error} helperText={helper_text}
            slotProps={{ ...params.slotProps, htmlInput: { ...params.slotProps.htmlInput, 'aria-label': aria_label, 'aria-description': title }, input: { ...params.slotProps.input,
                startAdornment: value ? <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, ml: 1 }}><RouteBadge option={value} />{show_content_icons && <ContentIcons option={value} max_icons={compact_value ? 5 : 2} />}</Box> : undefined,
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
            const visible_detail = disabled ?? entitySelectorDetail(option, plainItemLabel) ?? 'No items';
            return <Box component="li" key={key} {...rest} aria-label={detail === visible_detail ? undefined : `${option.label} ${detail}`} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <RouteBadge option={option} />
                <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                    <Typography variant="body2">{option.label}</Typography>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}><ContentIcons option={option} size={16} />
                        <Typography variant="caption" color="textSecondary" title={detail}>{visible_detail}</Typography></Box>
                </Box>
                {selected && <Check aria-hidden sx={{ fontSize: 18, color: 'text.secondary', flexShrink: 0 }} />}
            </Box>;
        }} />;
}
