import { Fragment, type MouseEvent } from 'react';
import { Box, Button, Link, Typography } from '@mui/material';
import { useGameNames } from '@/hooks/useGameNames';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { useBuildEditor } from '../editorPart';
import type { Stated } from '../model/belts';
import type { BeltConflict } from '../model/facts';
import { conflictValueText } from '../questions/formatConflict';
import { revealQuestion } from '../questions/revealBus';
import { selectShowAndFocusSettings } from '../questions/selectAndShow';

// Private to this module: only a field's own Reset, Clear, or Remove may suppress blur so its click drops the draft in one Undo step.
const preventBlur = (event: MouseEvent<HTMLElement>) => { event.preventDefault(); };

/** Button that selects and focuses a specific belt tile holding a statement. */
function TileLink({ tile }: { tile: number }) {
    const editor = useBuildEditor();
    const present = editor.entityOf(tile) !== null;
    if (!present) return <span>tile #{tile}</span>;
    return <Link component="button" type="button" variant="inherit" color="inherit"
        sx={{ fontWeight: 600, verticalAlign: 'baseline' }}
        onPointerEnter={() => editor.point([tile])} onPointerLeave={() => editor.point([])}
        onFocus={() => editor.point([tile])} onBlur={() => editor.point([])}
        onClick={() => selectShowAndFocusSettings(editor, [tile])}>
        tile #{tile}
    </Link>;
}

/** Shows which tile(s) hold a single agreed belt/lane statement, hidden when only the selected tile holds it. */
export function HeldByTiles({ tiles, selected_tile }: { tiles: readonly number[]; selected_tile?: number }) {
    if (tiles.length === 0) return null;
    if (selected_tile !== undefined && tiles.length === 1 && tiles[0] === selected_tile) return null;
    return <Typography variant="caption" color="textSecondary" sx={{ display: 'inline' }}>
        Held by {tiles.map((tile, index) => (
            <Fragment key={tile}>{index > 0 ? ', ' : ''}<TileLink tile={tile} /></Fragment>
        ))}
    </Typography>;
}

/**
 * Conflict banner shown when two or more tiles on a joined belt state different values for one field.
 * Lists every disagreeing value with links to its holding tiles and links to the open belt-conflict question.
 */
export function BeltConflictBanner({ field, values, question }: {
    field: BeltConflict['field'];
    values: readonly Stated<unknown>[];
    question: BeltConflict | null;
}) {
    const { itemLabel } = useGameNames();
    if (values.length <= 1) return null;
    return <Box role="alert" data-belt-conflict={field} sx={{
        p: 1, borderRadius: 1, border: '1px solid', borderColor: 'error.main', bgcolor: 'var(--studio-row)', display: 'grid', gap: 0.5,
    }}>
        <Typography variant="caption" sx={{ color: 'error.light', fontWeight: 700 }}>
            Joined tiles disagree on this value.
        </Typography>
        <Box component="ul" sx={{ m: 0, pl: 2, display: 'grid', gap: 0.25 }}>
            {values.map((entry, index) => (
                <Typography component="li" key={index} variant="caption">
                    <strong>{conflictValueText(field, entry.value, itemLabel)}</strong>
                    {' on '}
                    {entry.tiles.map((tile, tile_index) => (
                        <Fragment key={tile}>{tile_index > 0 ? ', ' : ''}<TileLink tile={tile} /></Fragment>
                    ))}
                </Typography>
            ))}
        </Box>
        <Typography variant="caption" color="textSecondary">
            Choosing a value here settles it on the selected tile.
            {question !== null && <>
                {' '}
                <Link component="button" type="button" variant="inherit" sx={{ fontWeight: 600 }}
                    onClick={() => revealQuestion(question.key)}>
                    Open question
                </Link>
            </>}
        </Typography>
    </Box>;
}

/** Shared override caption + Reset link for belt and lane overrides. */
export function BeltOverrideFooter({ status_id, calc_text, onReset }: {
    status_id: string;
    calc_text: string | null;
    onReset: () => void;
}) {
    return <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 1, alignItems: 'baseline' }}>
        <Typography id={status_id} variant="caption" sx={{ color: 'info.main', fontWeight: 700 }}>
            Override{calc_text !== null && <Box component="span" sx={VISUALLY_HIDDEN}>, calculated {calc_text}</Box>}
        </Typography>
        <Link component="button" type="button" variant="caption"
            sx={{ fontWeight: 700, color: 'info.main', textDecorationColor: 'currentcolor' }}
            onMouseDown={preventBlur} onClick={onReset}>
            {calc_text === null ? 'Reset' : `Reset to ${calc_text}`}
        </Link>
    </Box>;
}

/** Shared Clear link for plain belt settings (keeps clicking from blurring an active input first). */
export function BeltClearLink({ disabled, onClear }: { disabled: boolean; onClear: () => void }) {
    return <Link component="button" type="button" variant="caption" disabled={disabled} sx={{ fontWeight: 600 }}
        onMouseDown={preventBlur} onClick={onClear}>
        Clear
    </Link>;
}

/** Card for a belt or lane statement flagged as unused by `facts.unused`. */
export function UnusedBeltCard({ field, label, reason, tiles, selected_tile, disabled, onRemove }: {
    field: string;
    label: string;
    reason: string;
    tiles?: readonly number[];
    selected_tile?: number;
    disabled: boolean;
    onRemove: () => void;
}) {
    return <Box data-unused-field={field} sx={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, p: 1,
        border: '1px solid var(--studio-frame)', borderRadius: 1,
    }}>
        <Box sx={{ minWidth: 0, display: 'grid', gap: 0.25 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{label}</Typography>
            <Typography variant="caption" color="textSecondary">{reason}</Typography>
            {tiles !== undefined && tiles.length > 0 && <HeldByTiles tiles={tiles} selected_tile={selected_tile} />}
        </Box>
        <Button size="small" color="inherit" variant="outlined" disabled={disabled}
            onMouseDown={preventBlur} onClick={onRemove}
            sx={{ textTransform: 'none', flexShrink: 0 }}>
            Remove
        </Button>
    </Box>;
}
