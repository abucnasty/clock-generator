import type { ReactNode } from 'react';
import { Box, Tooltip } from '@mui/material';
import Edit from '@mui/icons-material/Edit';
import { useBuildEditor } from '../editorPart';
import type { EditorEntity } from '../model/entities';
import { overrideValueOf, type OverrideName } from '../model/overrides';

/** A value that a user can set in place of the calculated one: with a pencil where it is set, which names both */
export function OverrideValue({ entity, name, label, value, calculated, children }: {
    entity: EditorEntity;
    name: OverrideName;
    label: string;
    /** The value that counts */
    value: string;
    /** Without the override; null while it is not known */
    calculated: string | null;
    /** How the value is shown, where that is more than its words */
    children?: ReactNode;
}) {
    const { build } = useBuildEditor();
    const shown = children ?? value;
    if (overrideValueOf(build, entity, name) === undefined) return <>{shown}</>;
    const both = `${label} · ${calculated === null ? '' : `Calculated ${calculated} · `}Override ${value}`;
    return <Tooltip title={both}>
        <Box component="span" tabIndex={0} role="img" aria-label={both} data-override-value="" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, color: 'info.main', fontWeight: 600 }}>
            <Edit sx={{ fontSize: 14 }} />{shown}
        </Box>
    </Tooltip>;
}
