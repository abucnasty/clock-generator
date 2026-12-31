import type { ItemRef } from "clock-generator/light";
import { Box, Button, Popover, Typography } from '@mui/material';
import { useEffect, useLayoutEffect, useId, useRef, useState } from 'react';
import type { InserterFormData } from '@/utils/configForm/formData';
import { commonValue, selectionLabel } from '@/utils/bulkEdit';
import { editableRule } from '@/utils/enableControlDraft';
import { effectiveInserterStackSize } from '@/utils/inserterMetadata';
import { removeFilterSlot, setFilterSlot, usesBlacklist } from '@/utils/inserterFilters';
import type { BulkEditKind } from '@/utils/undoSnapshot';
import { themeTokens } from '@/theme/runtimeTokens';
import type { Theme } from '@mui/material/styles';
import { EnableControlModal } from '@/components/fields/EnableControlModal';
import { FilterSlotSelector } from '@/components/FilterSlotSelector';
import { StackSizeField } from '@/components/StackSizeField';

interface BulkEditBarProps {
    selected: InserterFormData[];
    filters_only?: boolean;
    total: number;
    priority_ids: ItemRef[];
    available_items: ItemRef[];
    item_names: string[];
    onSelectAll: () => void;
    onClear: () => void;
    onDone?: () => void;
    onReturnFocus: () => void;
    onApply: (updates: Partial<InserterFormData>, kind: BulkEditKind) => void;
}

/** The items the selected rows all take. A blacklist names what a row skips, so a selection with one shares none. */
const sharedFilters = (selected: InserterFormData[]) => selected.some(usesBlacklist) ? null : commonValue(selected, row => row.filters);

/** Draft controls apply exactly one chosen field to the selected rows. */
export function BulkEditBar({ selected, filters_only = false, total, priority_ids, available_items, item_names, onSelectAll, onClear, onDone, onReturnFocus, onApply }: BulkEditBarProps) {
    const bar_ref = useRef<HTMLDivElement>(null);
    const [stack, setStack] = useState<number | null>(() => commonValue(selected, row => row.stack_size) ?? null);
    const [filters_anchor, setFiltersAnchor] = useState<HTMLButtonElement | null>(null);
    const [filters, setFilters] = useState<ItemRef[]>(() => sharedFilters(selected) ?? []);
    const [filter_draft_edited, setFilterDraftEdited] = useState(false);
    const shared_filters = sharedFilters(selected);
    const empty = selected.length === 0;
    const mixed_filters = !empty && shared_filters === null && !filter_draft_edited;
    const mixed_filters_text = selected.some(usesBlacklist) ? 'The selection has a blacklist. Choose the items to take.' : 'Mixed filters — choose a set to apply';
    // The chosen filters are the items to take, whatever a row's filters meant before.
    const applyFilters = (chosen: ItemRef[] | undefined) => onApply({ filters: chosen, filter_mode: undefined }, 'filters');
    const [rule_open, setRuleOpen] = useState(false);
    const filters_id = useId();
    const title_id = useId();
    const label = selectionLabel(selected.map(row => row.id));
    const shared_rule = commonValue(selected, row => editableRule(row.overrides?.enable_control));
    const valid_stack = stack === null || (Number.isSafeInteger(stack) && stack >= 1);

    useLayoutEffect(() => {
        const bar = bar_ref.current;
        return () => { if (bar?.contains(document.activeElement)) onReturnFocus(); };
    }, [onReturnFocus]);

    useEffect(() => {
        const bar = bar_ref.current;
        if (!bar) return;
        const root = document.documentElement;
        const revealFocus = () => {
            const active = document.activeElement;
            if (!(active instanceof HTMLElement) || !active.closest('main') || bar.contains(active)) return;
            const box = active.getBoundingClientRect();
            const bar_box = bar.getBoundingClientRect();
            const sticky_top = parseFloat(getComputedStyle(bar).top);
            if (bar_box.width > 0 && bar_box.top <= sticky_top + 1 && box.top < bar_box.bottom && box.bottom > sticky_top) {
                active.scrollIntoView({ block: 'center' });
            }
        };
        const observer = new ResizeObserver(() => {
            root.style.setProperty('--sticky-under-header', `${bar.getBoundingClientRect().height}px`);
            revealFocus();
        });
        observer.observe(bar);
        document.addEventListener('focusin', revealFocus);
        return () => {
            observer.disconnect();
            document.removeEventListener('focusin', revealFocus);
            root.style.removeProperty('--sticky-under-header');
        };
    }, []);

    const filter_selection = JSON.stringify(selected.map(row => [row._uuid, row.filters, row.filter_mode]));
    const [filter_source, setFilterSource] = useState(filter_selection);
    if (filter_source !== filter_selection) {
        setFilterSource(filter_selection);
        setFilters(shared_filters ?? []);
        setFilterDraftEdited(false);
    }
    const stack_selection = JSON.stringify(selected.map(row => [row._uuid, row.stack_size]));
    const [stack_source, setStackSource] = useState(stack_selection);
    if (stack_source !== stack_selection) {
        setStackSource(stack_selection);
        setStack(commonValue(selected, row => row.stack_size) ?? null);
    }

    const closeFilters = () => setFiltersAnchor(null);
    return <Box ref={bar_ref} role="region" aria-label="Edit selected inserters" data-bulk-edit=""
        sx={{ position: 'sticky', top: 'calc(var(--app-header-height) + var(--build-panel-header-height, 40px))', zIndex: 2, bgcolor: (theme: Theme) => themeTokens(theme).surface.titleBar, border: 1, borderColor: 'divider', p: 0.75, mb: 0.75, display: 'flex', columnGap: 1, rowGap: 1, alignItems: 'center', flexWrap: 'wrap', containerType: 'inline-size', containerName: 'bulk-edit-bar', '& .MuiButton-root': { minHeight: 30, boxSizing: 'border-box' } }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', pr: { xs: 0, md: 2 }, borderRight: { xs: 0, md: 1 }, borderColor: 'divider', '@container bulk-edit-bar (max-width: 840px)': { flexBasis: '100%', pr: 0, borderRight: 0 } }}>
        <Typography variant="body2" role="status" sx={{ fontWeight: 600 }}>{selected.length} {selected.length === 1 ? 'inserter' : 'inserters'} selected</Typography>
        <Button color="inherit" size="small" onClick={onSelectAll} disabled={selected.length === total}>Select all</Button>
        <Button color="inherit" size="small" onClick={onClear} disabled={empty}>Clear selection</Button>
        {onDone && <Button color="inherit" size="small" onClick={onDone}>Done</Button>}
        </Box>
        <Box component="fieldset" disabled={empty} aria-label="Bulk changes" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', minWidth: 0, flex: '1 1 300px', border: 0, p: 0, m: 0, '@container bulk-edit-bar (max-width: 840px)': { flexBasis: '100%' }, ...(empty && { opacity: 0.5, pointerEvents: 'none' }) }}>
        {filters_only ? <>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
            <Box>
                {mixed_filters && <Typography variant="caption" color="textSecondary" sx={{ display: 'block', mb: 0.5 }}>{mixed_filters_text}</Typography>}
            <FilterSlotSelector filters={filters} item_names={item_names} priority={{ label: 'From selected sources', ids: priority_ids }}
                onFilterChange={(slot, item) => { setFilterDraftEdited(true); setFilters(setFilterSlot(filters, [], slot, item).filters ?? []); }}
                onRemoveFilter={slot => { setFilterDraftEdited(true); setFilters(removeFilterSlot(filters, [], slot).filters ?? []); }} />
            </Box>
            <Button variant="outlined" color="inherit" size="small" disabled={empty || filters.length === 0 || mixed_filters} onClick={() => applyFilters(filters)}>Apply filters to {selected.length}</Button>
            </Box>
            <Button variant="outlined" color="inherit" size="small" onClick={() => onApply({ filters: undefined }, 'auto-filters')}>Use Automatic for {selected.length}</Button>
        </> : <>
        <Box sx={{ display: 'flex', alignItems: 'start', gap: 1 }}>
            <StackSizeField label="Hand size" defer_validation value={stack} onValueChange={value => setStack(value)} placeholder="Automatic"
                preserve_input_on_blur problem={!valid_stack ? 'Enter a whole number of at least 1, or clear for Automatic.' : undefined} sx={{ width: 130 }} />
            <Button variant="outlined" color="inherit" size="small" onClick={() => onApply({ stack_size: stack ?? undefined }, 'stack')} disabled={!valid_stack}>Set</Button>
        </Box>
        <Button variant="outlined" color="inherit" size="small" onClick={event => {
            setFilters(shared_filters ?? []);
            setFilterDraftEdited(false);
            setFiltersAnchor(event.currentTarget);
        }} aria-haspopup="dialog" aria-expanded={filters_anchor !== null} aria-controls={filters_anchor ? filters_id : undefined}>Filters…</Button>
        <Button variant="outlined" color="inherit" size="small" onClick={() => setRuleOpen(true)}>Enabled override…</Button>
        </>}
        </Box>
        <Popover open={filters_anchor !== null} anchorEl={filters_anchor} onClose={closeFilters}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
            slotProps={{ paper: { id: filters_id, role: 'dialog', 'aria-labelledby': title_id, sx: { width: 380, maxWidth: 'calc(100vw - 32px)', maxHeight: 'calc(100vh - 32px)', overflow: 'auto' } } }}>
            <Box sx={{ p: 2 }}>
                <Typography id={title_id} component="h2" variant="subtitle1" sx={{ mb: 1.5 }}>Edit selected inserter filters</Typography>
                {mixed_filters && <Typography variant="body2" color="textSecondary" sx={{ mb: 1 }}>{mixed_filters_text}</Typography>}
                <FilterSlotSelector filters={filters} item_names={item_names} priority={{ label: "From the selected inserters' sources", ids: priority_ids }}
                    onFilterChange={(slot, item) => { setFilterDraftEdited(true); setFilters(setFilterSlot(filters, [], slot, item).filters ?? []); }}
                    onRemoveFilter={slot => { setFilterDraftEdited(true); setFilters(removeFilterSlot(filters, [], slot).filters ?? []); }} />
                <Box sx={{ mt: 2, display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                    <Button color="inherit" variant="outlined" disabled={mixed_filters} onClick={() => { closeFilters(); applyFilters(filters.length > 0 ? filters : undefined); }}>Apply</Button>
                    <Button color="inherit" onClick={() => { closeFilters(); onApply({ filters: undefined }, 'auto-filters'); }}>Use automatic filters</Button>
                    <Button color="inherit" onClick={closeFilters}>Cancel</Button>
                </Box>
            </Box>
        </Popover>
        <EnableControlModal open={rule_open} onClose={() => setRuleOpen(false)} entity_type="inserter" entity_id={0} entity_label={label}
            current_override={shared_rule ?? undefined} apply_unchanged={shared_rule === null}
            source_type={commonValue(selected, row => row.source.type) ?? undefined} sink_type={commonValue(selected, row => row.sink.type) ?? undefined}
            stack_size={commonValue(selected, effectiveInserterStackSize) ?? undefined}
            available_items={available_items} moved_items={priority_ids}
            onSave={override => onApply({ overrides: { enable_control: override } }, 'rule')} />
    </Box>;
}
