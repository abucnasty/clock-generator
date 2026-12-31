import { useMemo } from 'react';
import { Box, Button, Typography } from '@mui/material';
import { SelectField } from '@/controls/SelectField';
import { useGameNames } from '@/hooks/useGameNames';
import { countOf } from '@/utils/undoSnapshot';
import { asUserSectionEdit } from '../drawing/newsOfEdits';
import { useBuildEditor } from '../editorPart';
import { LookOnly } from '../LookOnly';
import { addToSectionEdit, chooseSectionEdit } from '../model/facts';
import {
    connectedOutsideOf,
    machineCountOf,
    matchingSectionOf,
    sectionOptionLabel,
    totalMachinesOf,
} from './sectionState';

type Choice = 'whole' | 'partial' | number;

/** Compact "Section to clock" selector shown at the top of the register and above List tabs when there are multiple sections or a section is chosen */
export function SectionChooser() {
    const editor = useBuildEditor();
    const { facts, entityOf, view } = editor;
    const { recipeLabel } = useGameNames();

    const matching = useMemo(() => matchingSectionOf(facts), [facts]);
    const connected = useMemo(() => connectedOutsideOf(facts), [facts]);

    if (facts.sections.length < 2 && facts.chosen === null && !facts.has_section) return null;

    const total_machines = totalMachinesOf(facts);
    const chosen_machines = facts.chosen === null ? total_machines : machineCountOf(facts, facts.chosen.entities, entityOf);
    const is_partial = facts.chosen !== null && matching === null;
    const has_stale_section = facts.has_section && facts.chosen === null;
    const value: Choice = facts.chosen === null ? 'whole' : matching !== null ? matching.key : 'partial';
    const options: Choice[] = [
        ...(is_partial ? ['partial' as const] : []),
        'whole',
        ...facts.sections.map(section => section.key),
    ];

    const renderOption = (choice: Choice): string => {
        if (choice === 'partial') return `Part of the build (${countOf(chosen_machines, 'machine', 'machines')})`;
        if (choice === 'whole') return total_machines > 0 ? `Whole build (${countOf(total_machines, 'machine', 'machines')})` : 'Whole build';
        const index = facts.sections.findIndex(section => section.key === choice);
        const section = facts.sections[index];
        return section === undefined ? '' : sectionOptionLabel(section, index, entityOf, recipeLabel);
    };

    const handleChange = (next: Choice) => {
        if (next === 'partial') return;
        if (next === 'whole') {
            editor.edit(asUserSectionEdit(chooseSectionEdit(null)));
            return;
        }
        const section = facts.sections.find(it => it.key === next);
        if (section !== undefined) editor.edit(asUserSectionEdit(chooseSectionEdit({ entities: section.entities })));
    };

    const control = <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
        <SelectField<Choice> fullWidth label="Section to clock" value={value} options={options}
            render={renderOption} disabled={choice => choice === 'partial'} onChange={handleChange}
            onChooseAgain={() => { if (value === 'whole' && facts.has_section) handleChange('whole'); }}
            sx={{ minWidth: 0, '& .MuiSelect-select': { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }} />
        {is_partial && <Typography variant="caption" color="textSecondary" data-section-partial="">
            The chosen entities are not one whole section. Choose a section to clock or the whole build.
        </Typography>}
        {has_stale_section && view !== 'diagram' && <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75 }}>
            <Typography variant="caption" color="textSecondary">An earlier section choice is still stored.</Typography>
            <Button size="small" color="inherit" variant="outlined" data-clear-section="" sx={{ textTransform: 'none' }}
                onClick={() => handleChange('whole')}>
                Clear section
            </Button>
        </Box>}
        {view !== 'diagram' && connected.length > 0 && <Box>
            <Button size="small" color="inherit" variant="outlined" data-add-connected="" sx={{ textTransform: 'none' }}
                onClick={() => editor.edit(asUserSectionEdit(addToSectionEdit(connected, facts)))}>
                Add {countOf(connected.length, 'connected entity', 'connected entities')}
            </Button>
        </Box>}
    </Box>;

    return <Box component="section" aria-label="Section to clock" data-section-chooser=""
        sx={{ px: 1.5, py: 1, bgcolor: 'var(--studio-ruler)', borderBottom: '1px solid var(--studio-frame)', minWidth: 0 }}>
        {view === 'diagram' ? <LookOnly hint="Change the section in Layout.">{control}</LookOnly> : control}
    </Box>;
}
