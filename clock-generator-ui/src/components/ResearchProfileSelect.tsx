import { Box, Typography } from '@mui/material';
import { SelectField } from '@/controls/SelectField';

interface ResearchProfileChoice {
    id: string;
    name: string;
    is_template: boolean;
}

interface ResearchProfileSelectProps {
    /** The templates and the profiles, in the order they show */
    entries: readonly ResearchProfileChoice[];
    /** The id of the chosen profile or template */
    value: string;
    onChange: (id: string) => void;
    /** The chosen profile was picked again, which is no change */
    onChooseAgain?: () => void;
    label?: string;
    full_width?: boolean;
    /** The small inline form for a header bar: as wide as the chosen name, never the full width */
    compact?: boolean;
}

/** The list of research profiles and the two templates, to choose one from. A template is marked as one in the list. */
export function ResearchProfileSelect({ entries, value, onChange, onChooseAgain, label = 'Profile', full_width = true, compact = false }: ResearchProfileSelectProps) {
    const by_id = new Map(entries.map(entry => [entry.id, entry]));
    const field = <SelectField label={label} fullWidth={compact ? false : full_width} value={value} options={entries.map(entry => entry.id)} onChange={onChange} onChooseAgain={onChooseAgain}
        render={id => by_id.get(id)?.name ?? id}
        renderOption={id => <Box sx={{ display: 'flex', gap: 1, alignItems: 'baseline', justifyContent: 'space-between', width: '100%' }}>
            <span>{by_id.get(id)?.name ?? id}</span>
            {by_id.get(id)?.is_template && <Typography variant="caption" color="textSecondary">Template</Typography>}
        </Box>} />;
    return compact ? <Box data-compact="" sx={{ display: 'inline-flex', minWidth: 160, maxWidth: 260 }}>{field}</Box> : field;
}
