import { Autocomplete, Box, TextField, Typography, type SxProps, type Theme } from '@mui/material';
import { isItemRef, type ItemRef } from 'clock-generator/light';
import { Check } from '@mui/icons-material';
import { useState, type ReactNode } from 'react';
import { useGameNames } from '../hooks/useGameNames';
import { ENTITY_TYPE_LABELS, entitySelectorKey, entitySelectorDetail, searchEntityOptions, type EntitySelectorOption } from '../utils/entitySelector';
import { ContentIcons, RouteBadge } from './RouteIdentity';

/** One searchable picker and identity for route endpoints and timeline inspection. */
export function EntitySelector<T extends EntitySelectorOption>({ options, value, onChange, id, label, ariaLabel = label, helperText, error = false, readOnly = false, rowFirst = false, showContentIcons = true, compactValue = false, disabledReason, namedChoice, sx }: {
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
    const { itemLabel } = useGameNames();
    const [search, setSearch] = useState<string>();
    const plainItem = (item: ItemRef | string) => itemLabel(isItemRef(item) ? item.name : item);
    const fieldLabel = (option: T, label: typeof itemLabel) => {
        const detail = option.belt ? undefined : entitySelectorDetail(option, label);
        return detail ? `${option.label} - ${detail}` : option.label;
    };
    const title = value ? [fieldLabel(value, itemLabel), value.belt?.lanes.map((lane, i) => `Lane ${i + 1}: ${lane.ingredient ? itemLabel(lane.ingredient) : 'empty'}`).join(' · ')].filter(Boolean).join(' — ') : undefined;
    const choiceLabel = (option: T | NonNullable<typeof namedChoice>) => 'type' in option ? fieldLabel(option, plainItem) : option.label;
    const choiceKey = (option: T | NonNullable<typeof namedChoice>) => 'type' in option ? entitySelectorKey(option) : 'named-choice';
    return <Autocomplete<T | NonNullable<typeof namedChoice>, false, boolean> id={id} size="small" sx={sx}
        options={namedChoice ? [namedChoice, ...options] : [...options]} value={namedChoice?.selected ? namedChoice : value ?? null} readOnly={readOnly}
        onClose={() => setSearch(undefined)}
        inputValue={search ?? (namedChoice?.selected ? namedChoice.label : value ? compactValue ? value.label : fieldLabel(value, plainItem) : '')}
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
            const visibleDetail = disabled ?? entitySelectorDetail(option, plainItem) ?? 'No items';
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
