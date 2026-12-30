import { Box, Button, Typography } from '@mui/material';
import ArrowForward from '@mui/icons-material/ArrowForward';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import type { ConfigurationTarget } from '../../useConfigurationFocus';
import { memo, useMemo, useRef, type ReactNode } from 'react';
import {
    isContainerChest,
    type BeltFormData,
    type ChestFormData,
    type DrillFormData,
    type InserterFormData,
    type MachineFormData,
} from '@/utils/configForm/formData';
import type { RecipeLookup } from '@/worker/types';
import { useGameNames } from '@/hooks/useGameNames';
import { useAnnounce } from '@/hooks/useMessages';
import { entityOptionsOf, findOption, type EntityOption } from '@/utils/inserterOptions';
import { inferInserterItems, sourceItemsOf } from '@/utils/inferInserterItems';
import { BLACKLIST_NOTE, filtersLabel, filtersUpdate, removeFilterSlot, setFilterSlot, usesAutomaticFilters, usesBlacklist } from '@/utils/inserterFilters';
import { DROP_ROUTE_READ_ONLY, endpointUpdate } from '@/utils/inserterMetadata';
import { InserterKindFields } from '@/components/fields/InserterKindFields';
import { FilterSlotSelector } from '@/components/FilterSlotSelector';
import { NearLaneSelect } from '@/components/NearLaneSelect';
import { PickupTypeSelect } from '@/components/PickupTypeSelect';
import { InserterStackSizeControl } from '@/components/fields/InserterStackSizeControl';
import { EntitySelector } from '@/components/EntitySelector';
import { entityLabel } from 'clock-generator/light';

const PICKER_GROUP_SX = { display: 'flex', gap: 1, alignItems: 'center', minWidth: 0, alignSelf: 'start' };

export interface InserterEditorProps {
    focus?: ConfigurationTarget;
    value: InserterFormData;
    label: string;
    layout: 'row' | 'stacked' | 'workbench';
    /** Inserter identity and reorder controls in the unified List workbench. */
    identity?: ReactNode;
    machines: MachineFormData[];
    inserters: InserterFormData[];
    belts: BeltFormData[];
    chests: ChestFormData[];
    /** The drills: a container holds what the ones that drop into it mine */
    drills?: readonly DrillFormData[];
    item_names: string[];
    getRecipeInfo: RecipeLookup;
    onChange: (updates: Partial<InserterFormData>) => void;
    /** Caller-owned rule controls, rendered alongside the row's capacity and filters. */
    row_actions?: ReactNode;
    /** Header actions follow the route fields in keyboard order, before expanded settings. */
    route_actions?: ReactNode;
    /** Stack and enable rule beside the route. */
    route_summary?: ReactNode;
    rowSettings?: (fields: ReactNode) => ReactNode;
    /** A List card shares its memoized options across its rows. */
    options?: EntityOption[];
}

const NO_DRILLS: readonly DrillFormData[] = [];

/** Stateless shared fields: the row commits changes live; the dialog passes a draft setter. */
export const InserterEditor = memo(function InserterEditor({ focus, value, label, layout, machines, inserters, belts, chests, drills = NO_DRILLS, item_names, getRecipeInfo, onChange, row_actions, route_actions, route_summary, rowSettings, options, identity }: InserterEditorProps) {
    const row = layout !== 'stacked';
    const workbench = layout === 'workbench';
    const { recipeLabel } = useGameNames();
    const announce = useAnnounce();
    const first_filter = useRef<HTMLButtonElement>(null);
    const filters_ref = focus?.action === 'filters' ? focus.field : first_filter;
    const own_options = useMemo(() => options ?? entityOptionsOf(machines, belts, chests, recipeLabel, { inserters, getRecipeInfo, drills }), [options, machines, belts, chests, recipeLabel, inserters, getRecipeInfo, drills]);
    const crafting_machines = useCraftingMachines();
    const inferred = useMemo(() => inferInserterItems(value, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills), [value, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills]);
    const priority = useMemo(() => ({ label: `From ${findOption(own_options, value.source.type, value.source.id)?.label ?? 'source'}`, ids: sourceItemsOf(value.source, machines, belts, chests, getRecipeInfo, inserters, drills) }), [own_options, value.source, machines, belts, chests, getRecipeInfo, inserters, drills]);
    const filterChange = (result: ReturnType<typeof setFilterSlot>) => {
        onChange(filtersUpdate(result.filters));
        if (result.becameExplicit) announce(`${label}'s filters are now set by hand.`);
    };
    const routeOption = (side: 'source' | 'sink') => {
        const option = findOption(own_options, value[side].type, value[side].id);
        const chest = option?.type === 'chest' ? chests.find(chest => chest.id === option.id) : undefined;
        if (!option || !chest || !isContainerChest(chest) || usesBlacklist(value)) return option;
        // Show this route's items in the field: a silo's incoming ingredients can differ from its outgoing cargo.
        const items = usesAutomaticFilters(value.filters) ? inferred : value.filters?.filter(Boolean) ?? [];
        return { ...option, ingredient_icons: items.length ? items : undefined,
            sublabel: items.length ? undefined : 'No items inferred' };
    };
    const drop_note = value.sink.drop && `Drop: ${value.sink.drop.lane === undefined ? 'either lane' : `lane ${value.sink.drop.lane}`}, position ${value.sink.drop.position}. ${DROP_ROUTE_READ_ONLY}`;
    const picker = (side: 'source' | 'sink', name: string) => (
        <EntitySelector label={name} aria_label={`${name}, ${label}`} options={own_options}
            input_ref={side === 'source' && focus?.action === 'source' ? focus.field : undefined}
            compact_value={workbench}
            show_content_icons={!workbench}
            sx={row ? { flex: '1 1 160px', minWidth: 0 } : { width: '100%' }}
            read_only={value.sink.drop !== undefined} value={routeOption(side)}
            error={!findOption(own_options, value[side].type, value[side].id)}
            helper_text={!workbench && drop_note && side === 'sink' ? drop_note
                : !findOption(own_options, value[side].type, value[side].id) ? `${entityLabel(value[side].type, value[side].id)} is unavailable.` : undefined}
            onChange={option => onChange(endpointUpdate(value, side, { type: option.type, id: option.id }))}
            row_first={side === 'source'} />
    );
    const filter_fields = (
            <Box sx={row ? { alignSelf: 'start', minWidth: 0, flex: '1 1 180px' } : { mt: 2 }}>
                {usesBlacklist(value) && <Typography variant="caption" component="div">{filtersLabel(value, 'Automatic', 'Explicit')}</Typography>}
                <FilterSlotSelector first_ref={filters_ref} compact={row} filters={value.filters} inferred_filters={inferred} item_names={item_names} priority={priority}
                    onFilterChange={(slot, item) => filterChange(setFilterSlot(value.filters, inferred.slice(0, 5), slot, item))}
                    onRemoveFilter={slot => filterChange(removeFilterSlot(value.filters, inferred.slice(0, 5), slot))} />
                {!row && <Typography variant="caption" color="textSecondary" sx={{ display: 'block', mt: 1 }}>{usesAutomaticFilters(value.filters) ? inferred.length ? 'Automatic filters · From source and destination' : 'Automatic · No items inferred' : usesBlacklist(value) ? BLACKLIST_NOTE : 'Explicit · Set by hand'}</Typography>}
                {row && usesBlacklist(value) && <Typography variant="caption" color="textSecondary" sx={{ display: 'block' }}>{BLACKLIST_NOTE}</Typography>}
                {!usesAutomaticFilters(value.filters) && <Box sx={{ mt: row ? 0 : 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5 }}>
                    <Button size="small" color="inherit" onClick={() => {
                        // The return action disappears; slot zero survives the switch back to Automatic.
                        filters_ref.current?.focus();
                        onChange(filtersUpdate(undefined));
                        announce(`${label}'s filters follow its source and destination again.`);
                    }}>Use automatic filters</Button>
                </Box>}
            </Box>
    );
    const advanced_fields = (
        <Box sx={row ? { display: 'flex', gridColumn: '1 / -1', flexWrap: 'wrap', alignItems: 'start', gap: 1.5, minWidth: 0 } : { display: 'contents' }}>
            {workbench && <PickupTypeSelect input_ref={focus?.action === 'pickup' ? focus.field : undefined} source={value.source} entity_label={label} onChange={source => onChange({ source })} />}
            {row && <NearLaneSelect compact source={value.source} belts={belts} entity_label={label} onChange={source => onChange({ source })} />}
            {row && <InserterKindFields value={value} label={label} compact onChange={onChange} />}
            <InserterStackSizeControl id={`${row ? '' : 'diagram-'}inserter-stack-size-${value.id}`}
                value={value} label={label} compact={row} onChange={stack_size => onChange({ stack_size })} />
            {!workbench && filter_fields}
            {row && row_actions}
        </Box>
    );
    if (workbench) return <>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr) 16px auto 16px minmax(0, 1fr) 80px auto',
            gap: 0.625, alignItems: 'center', minWidth: 0,
            '& .MuiAutocomplete-root .MuiInputBase-root': { pl: 0.25, fontSize: 14 },
            '& .MuiAutocomplete-root .MuiAutocomplete-input': { minWidth: '0 !important' }, '& [data-workbench-actions] .MuiIconButton-root': { p: 0.625 },
            '@container inserter-row (max-width: 829px)': {
                gridTemplateColumns: 'auto minmax(0, 1fr) auto',
                '& > [data-workbench-source], & > [data-workbench-filters], & > [data-workbench-sink]': { gridColumn: '1 / -1' },
                '& > [data-workbench-status]': { gridColumn: 2, gridRow: 1 },
                '& > [data-workbench-actions]': { gridColumn: 3, gridRow: 1 },
                '& > [data-workbench-arrow]': { display: 'none' },
            } }}>
            <Box data-workbench-identity="" sx={{ display: 'flex', alignItems: 'center' }}>{identity}</Box>
            <Box data-workbench-source="" sx={{ minWidth: 0 }}>{picker('source', 'Source')}</Box>
            <ArrowForward data-workbench-arrow="" aria-hidden sx={{ fontSize: 16, color: 'text.secondary' }} />
            <Box data-workbench-filters="" sx={{ minWidth: 0, width: 'max-content', maxWidth: 190 }}>{filter_fields}</Box>
            <ArrowForward data-workbench-arrow="" aria-hidden sx={{ fontSize: 16, color: 'text.secondary' }} />
            <Box data-workbench-sink="" sx={{ minWidth: 0 }}>{picker('sink', 'Destination')}</Box>
            <Box data-workbench-status="" sx={{ color: 'text.secondary', overflowWrap: 'anywhere', lineHeight: 1.25 }}>{route_summary}</Box>
            <Box data-workbench-actions="" sx={{ display: 'flex', alignItems: 'center' }}>{route_actions}</Box>
        </Box>
        {drop_note && <Typography variant="caption" color="textSecondary" sx={{ pl: { md: 1 }, mt: 0.25 }}>{drop_note}</Typography>}
        {rowSettings ? rowSettings(advanced_fields) : advanced_fields}
    </>;
    const fields = <>
        {!row && <InserterKindFields value={value} label={label} compact={false} onChange={onChange} />}
        <Box sx={row ? { ...PICKER_GROUP_SX, flexWrap: 'wrap' } : { display: 'contents' }}>
            {picker('source', 'Source')}
            <PickupTypeSelect compact={row} source={value.source} entity_label={label} onChange={source => onChange({ source })} />
            {!row && <NearLaneSelect compact={row} source={value.source} belts={belts} entity_label={label} onChange={source => onChange({ source })} />}
        </Box>
        <Box sx={row ? PICKER_GROUP_SX : { display: 'contents' }}>
            {row && <Typography variant="body2" color="textSecondary" sx={{ display: { xs: 'none', md: 'block' } }}>→</Typography>}
            {picker('sink', 'Destination')}
        </Box>
        {row && route_actions}
        {row && rowSettings ? rowSettings(advanced_fields) : advanced_fields}
    </>;
    return row ? fields : <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>{fields}</Box>;
});
