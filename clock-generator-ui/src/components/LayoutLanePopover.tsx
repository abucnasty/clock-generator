import { useEffect, useRef } from 'react';
import { Box, IconButton, Paper, Popper, Typography } from '@mui/material';
import { Close } from '@mui/icons-material';
import { ANOTHER_ITEM } from '../utils/blueprintPaste';
import { entityLabel } from '../utils/entityLabel';
import type { LaneEditor, LaneEditorBelt, LaneEditorLane } from '../utils/layoutLanes';
import { GameName } from './GameName';
import { ItemIcon } from './ItemIcon';
import { ItemPickerField, ItemPickerSuggestions } from './ItemPickerField';
import { LaneRateField } from './LaneFactFields';

interface LayoutLanePopoverProps {
    belt_id: number;
    belt: LaneEditorBelt;
    editor: LaneEditor;
    /** The element of the belt's tile the popover stands beside */
    anchor: SVGGElement;
    /** Changes whenever the picture pans or zooms, so that the popover follows its tile */
    followed: unknown;
    onClose(): void;
}

function LaneEditorRow({ belt_id, lane, marked, editor }: { belt_id: number; lane: LaneEditorLane; marked: boolean; editor: LaneEditor }) {
    const { candidates } = lane;
    return (
        <Box data-lane-editor={lane.id} data-marked={marked ? '' : undefined}
            sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, mb: 1, p: 0.5, borderRadius: 1, border: '2px solid', borderColor: marked ? 'secondary.main' : 'transparent' }}>
            {candidates !== null && <Typography variant="body2" sx={{ fontWeight: 700 }}>Lane {lane.id} ({lane.side} of travel)</Typography>}
            {candidates === null ? (
                <Box sx={{ display: 'flex', gap: 0.5, alignItems: 'center' }}>
                    {lane.item && <ItemIcon item={lane.item} size={20} alt="" />}
                    <Typography variant="body2">Lane {lane.id}: {lane.item ? <GameName id={lane.item} with_quality_pip /> : 'No item'} <Typography component="span" variant="caption">({lane.side} of travel)</Typography></Typography>
                </Box>
            ) : (
                <Box sx={{ display: 'flex', gap: 0.25, alignItems: 'center', flexWrap: 'wrap' }}>
                    <ItemPickerSuggestions options={candidates} value={lane.item} labelFor={name => `${name} for lane ${lane.id}`}
                        onChange={item => editor.onEdit(belt_id, lane.id, item)} />
                    <ItemPickerField label={ANOTHER_ITEM} input_aria_label={`${ANOTHER_ITEM} for lane ${lane.id}`} value={lane.item ?? null} sx={{ width: 170 }}
                        clearable={false} options={[...new Set([...candidates.map(item => item.name), ...editor.item_names])]}
                        onChange={value => { if (value !== null) editor.onEdit(belt_id, lane.id, value); }} />
                </Box>
            )}
            {lane.rate !== undefined && (
                <LaneRateField label="Items a second" mode="positive" sx={{ width: 150 }} value={lane.rate ?? undefined} input_aria_label={`Items a second for lane ${lane.id}`}
                    onChange={value => { if (value !== undefined) editor.onRate?.(belt_id, lane.id, value); }} />
            )}
        </Box>
    );
}

/**
 * The editor of the selected belt: its lanes, each with the items to pick from, beside the belt's tile. It stays in the
 * place of the view (no portal), so that a dialog around the view keeps its focus inside the editor.
 */
export function LayoutLanePopover({ belt_id, belt, editor, anchor, followed, onClose }: LayoutLanePopoverProps) {
    const popper = useRef<{ update(): unknown } | null>(null);
    useEffect(() => { void popper.current?.update(); }, [followed, anchor]);
    return (
        <Popper open anchorEl={anchor} placement="right-start" disablePortal popperRef={instance => { popper.current = instance; }} popperOptions={{ strategy: 'fixed' }} sx={{ zIndex: 2 }}>
            <Paper elevation={8} role="group" aria-label={`Lanes of ${entityLabel('belt', belt_id)}`} sx={{ p: 1.5, width: 330, ml: 1, border: '1px solid', borderColor: 'divider' }}>
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 0.5 }}>
                    <Typography variant="subtitle2">{entityLabel('belt', belt_id)}</Typography>
                    <IconButton size="small" aria-label={`Close the lanes of ${entityLabel('belt', belt_id)}`} onClick={onClose}><Close fontSize="small" /></IconButton>
                </Box>
                {belt.lanes.map(lane => <LaneEditorRow key={lane.id} belt_id={belt_id} lane={lane} marked={editor.marked_lane === lane.id} editor={editor} />)}
            </Paper>
        </Popper>
    );
}
