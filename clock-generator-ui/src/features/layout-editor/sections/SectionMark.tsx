import { useMemo } from 'react';
import { Box, Button, Typography } from '@mui/material';
import { asUserSectionEdit } from '../drawing/newsOfEdits';
import { useBuildEditor } from '../editorPart';
import type { EditorEntity } from '../model/entities';
import { addToSectionEdit } from '../model/facts';
import { sectionIndexOf } from './sectionState';

const BADGE_SX = {
    px: 0.75, py: 0.125, borderRadius: 1, fontSize: 12, fontWeight: 600,
    whiteSpace: 'nowrap', flexShrink: 0, color: 'text.secondary', bgcolor: 'var(--studio-panel)',
    border: '1px solid var(--studio-frame)',
} as const;

/** Status mark shown on register rows and the settings head when a section is chosen and the entity is left out */
export function SectionMark({ entity }: { entity: EditorEntity }) {
    const { entities, facts } = useBuildEditor();
    const index = useMemo(() => sectionIndexOf(entities, facts), [entities, facts]);
    if (!index.has_choice) return null;
    const info = index.infoOf(entity);
    if (!info.left_out) return null;
    // Inserter rows without a read row already render visible "Left out" inside the row text
    return <Box component="span" data-left-out-mark={entity.entity_number} sx={BADGE_SX}>Left out</Box>;
}

/** Notice shown inside entity settings for a single entity left out of the chosen section, with an action to add it */
export function OutsideSectionNote({ entity }: { entity: EditorEntity }) {
    const editor = useBuildEditor();
    const { entities, facts, view } = editor;
    const index = useMemo(() => sectionIndexOf(entities, facts), [entities, facts]);
    const info = index.infoOf(entity);
    if (!index.has_choice && info.section_index === null) return null;
    return <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, pt: 1.25 }} data-section-settings-note="">
        {info.section_index !== null && <Typography variant="body2" color="textSecondary" sx={{ fontWeight: 600 }}>Section {info.section_index}</Typography>}
        {info.left_out && <Typography variant="body2" color="textSecondary">Left out of the chosen section.</Typography>}
        {info.can_add && view !== 'diagram' && <Button size="small" color="inherit" variant="outlined" data-add-to-section="" sx={{ textTransform: 'none' }}
            onClick={() => editor.edit(asUserSectionEdit(addToSectionEdit([entity.entity_number], facts)))}>
            Add to section
        </Button>}
    </Box>;
}
