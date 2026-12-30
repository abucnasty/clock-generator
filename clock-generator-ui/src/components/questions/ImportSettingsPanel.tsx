import { Badge, Box, Button, Chip, Typography } from '@mui/material';
import { entityLabel, type ItemRef } from 'clock-generator/light';
import type { ImportInputs } from 'clock-generator/browser';
import type { ReactNode } from 'react';
import { useGameNames } from '@/hooks/useGameNames';
import { FilterSlotSelector } from '@/components/FilterSlotSelector';
import { assumedStacksText, circuitFilterCheck, circuitFilterLabel, entitiesByNumber, GROUPED_NOTE, leftOutRows, notReadText, numbersUsedText, PLEASE_CHECK, readText } from '@/utils/blueprintPaste';
import { removeFilterSlot, setFilterSlot } from '@/utils/inserterFilters';
import type { PastedBlueprint } from '@/worker/types';
import { circuitFilterRows } from './importPanelWords';
import { LinkedText, PictureLink } from './PictureLink';

/** The Import settings button: a warning count where circuit filters wait to be checked, so they are never hidden */
export function ImportSettingsButton({ checks, open, onClick }: { checks: number; open: boolean; onClick: () => void }) {
    return <Badge color="warning" badgeContent={checks} invisible={checks === 0}>
        <Button size="small" variant={open ? 'contained' : 'outlined'} color="inherit" aria-pressed={open} onClick={onClick}
            aria-label={checks === 0 ? 'Import settings' : `Import settings, ${checks} to check`}>Import settings</Button>
    </Badge>;
}

/** A machine or drill of the paste that gets no row, with the words of its reason */
interface NoRow { entity_number: number; number?: number; words: string }

/** The machines that are not clocked, or the drills that are left out, each in the words of its box in the drawing */
function NoRowList({ label, entity, rows }: { label: string; entity: 'machine' | 'drill'; rows: readonly NoRow[] }) {
    if (rows.length === 0) return null;
    return <Box component="ul" aria-label={label} sx={{ m: 0, pl: 2.5 }}>
        {rows.map(row => <Typography key={row.entity_number} component="li" variant="body2" {...(entity === 'machine' && { 'data-not-clocked': row.entity_number })}>
            <PictureLink name={entityLabel(entity, row.number ?? row.entity_number)} entity={{ entity_number: row.entity_number }} />, {row.words}
        </Typography>)}
    </Box>;
}

interface ImportSettingsPanelProps {
    pasted: PastedBlueprint;
    filter_edits?: ImportInputs['inserterFilters'];
    onFilterEdit?: (entity: number, items: ItemRef[]) => void;
    item_names: readonly string[];
    /** The heading: Import settings, or Ready to import where nothing is left to answer */
    heading: ReactNode;
    /** The machines of the paste that are not clocked, each with its reason, as the drawing marks them */
    not_clocked?: readonly NoRow[];
    /** The drills of the paste that the import leaves out, each with its reason, as the drawing marks them */
    left_out_drills?: readonly NoRow[];
    /** The dialog's own rows: Plan as, the setpoint, the lists and the notes */
    children?: ReactNode;
}

/**
 * Import settings, below the drawing: the research profile's details, the circuit filters to check, then the dialog's rows
 * (Plan as, the setpoint, each list with its counts, machine values, crossings, details and notes). The controls are the
 * dialog's own, moved here, not copies.
 */
export function ImportSettingsPanel({ pasted, filter_edits, onFilterEdit, item_names, heading, not_clocked = [], left_out_drills = [], children }: ImportSettingsPanelProps) {
    const { itemLabel } = useGameNames();
    const entity_of = entitiesByNumber(pasted.entities);
    const not_read_names = new Set(pasted.notes.filter(note => note.code === GROUPED_NOTE).map(note => entity_of.get(note.entity_number)?.name).filter(name => name !== undefined));
    const not_read = notReadText(pasted.ignored, itemLabel, leftOutRows(pasted.notes, pasted.entities));
    const assumed_stacks = assumedStacksText(pasted.research.bonuses);
    const filter_rows = circuitFilterRows(pasted, filter_edits);
    const filter_items = filter_rows.length > 0 ? [...item_names] : [];
    return <Box role="region" aria-label="Import settings" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {heading}
        <Box data-research-details="">
            <Typography variant="body2" color="textSecondary">Numbers used: {numbersUsedText(pasted.research.bonuses)}</Typography>
            {assumed_stacks !== null && <Typography variant="body2">{assumed_stacks}</Typography>}
            <Typography variant="body2">
                {readText(pasted.read)}{not_read && ` ${not_read}`}
                {not_read_names.size > 0 && ` The site has no data for ${[...not_read_names].map(name => itemLabel(name)).join(', ')}.`}
            </Typography>
        </Box>
        <NoRowList label="Not clocked" entity="machine" rows={not_clocked} />
        <NoRowList label="Left out drills" entity="drill" rows={left_out_drills} />
        {onFilterEdit && filter_rows.map(({ entity, row, items }) => <Box key={entity} role="group" aria-label={circuitFilterLabel(row)}>
            <Typography variant="subtitle2">{circuitFilterLabel(row)}</Typography>
            <Typography variant="body2">
                <LinkedText text={circuitFilterCheck(row)} names={[{ name: entityLabel('inserter', row), entity: { entity_number: entity } }]} /> <Chip component="span" size="small" label={PLEASE_CHECK} color="warning" variant="outlined" />
            </Typography>
            <FilterSlotSelector filters={items} item_names={filter_items}
                onFilterChange={(slot, item) => onFilterEdit(entity, setFilterSlot(items, [], slot, item).filters ?? [])}
                onRemoveFilter={slot => onFilterEdit(entity, removeFilterSlot(items, [], slot).filters ?? [])} />
        </Box>)}
        {children}
    </Box>;
}
