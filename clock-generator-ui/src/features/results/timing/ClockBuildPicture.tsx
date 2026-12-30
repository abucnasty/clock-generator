import { Box, Typography } from '@mui/material';
import { useCallback, useMemo } from 'react';
import { CombinatorLegend } from '@/components/CombinatorLegend';
import { LayoutEntityPicture } from '@/components/LayoutEntityPicture';
import type { LayoutPlayback } from '@/components/LayoutPicture';
import { useGameNames } from '@/hooks/useGameNames';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { entityLabelIn } from '@/utils/entityLabel';
import type { EntitySelection } from '@/utils/entitySelector';
import type { BuildPicture } from '@/utils/layoutBuildPicture';
import { joinLayer, lettersLayer, numbersLayer, outlinesLayer, pinnedOf, pinTool } from '@/utils/layoutClockLayers';
import { combinatorOfEntity, summarisedCombinatorsOf } from '@/utils/layoutCombinators';
import type { SceneItem } from '@/utils/layoutRouteScene';
import type { ClockInstallFacts } from '@/worker/installFacts';

const NOTHING: ReadonlySet<string> = new Set();
const NO_DRILLS: NonNullable<ConfigFormData['drills']>['configs'] = [];
const nameOf = (item: SceneItem) => item.kind === 'box' ? item.box.name : item.kind === 'piece' ? item.piece.name : item.kind === 'inserter' ? item.inserter.name : undefined;

/** The picture of a build that is edited on its layout, beside the timeline of its clock: letters, what is on, and what the timeline points at lie over it as layers */
export function ClockBuildPicture({ picture, form, install, selection, onSelectionChange, height, zoom_slot, playback: { on, outlined, onPoint } }: {
    picture: BuildPicture;
    /** The rows that the clock was made for */
    form: Pick<ConfigFormData, 'machines' | 'inserters' | 'chests' | 'drills'>;
    install: ClockInstallFacts | null;
    selection: EntitySelection | null;
    onSelectionChange(selection: EntitySelection | null): void;
    height: number;
    zoom_slot: HTMLElement | null;
    playback: LayoutPlayback;
}) {
    const { iconLabel, recipeLabel, itemLabel } = useGameNames();
    const { inserters, chests } = form;
    const drills = form.drills?.configs ?? NO_DRILLS;
    const combinators = useMemo(() => summarisedCombinatorsOf(install, { inserters, drills, chests }), [install, inserters, drills, chests]);
    const row = selection === null ? null : `${selection.kind}:${selection.id}`;
    const selected = useMemo(() => row === null ? undefined : combinatorOfEntity(combinators).get(row), [combinators, row]);

    // each layer is kept while it stays the same; at a tick only the numbers change
    const numbers = useMemo(() => numbersLayer(picture, on), [picture, on]);
    const outlines = useMemo(() => outlinesLayer(picture, outlined), [picture, outlined]);
    const join = useMemo(() => selected === undefined ? [] : [joinLayer(picture, selected)], [picture, selected]);
    const letters = useMemo(() => lettersLayer(picture, combinators, selected), [picture, combinators, selected]);
    // the numbers last: the rim of a selected letter covers none
    const layers = useMemo(() => [...join, outlines, letters, numbers], [join, outlines, letters, numbers]);

    const keys = useMemo(() => row === null ? NOTHING : new Set(picture.keys.get(row)), [picture, row]);
    const onPicked = useCallback((next: ReadonlySet<string>) => onSelectionChange(pinnedOf(picture, next)), [picture, onSelectionChange]);
    const tool = useMemo(() => pinTool(picture, entity => onPoint?.(entity)), [picture, onPoint]);
    const labelOf = useCallback((item: SceneItem) => {
        const entity = pinnedOf(picture, new Set([item.key])), name = nameOf(item);
        const made = item.kind === 'box' ? item.box.corner : undefined;
        return [entity === null ? name === undefined ? '' : iconLabel(name) : entityLabelIn(chests, entity.kind, entity.id), made && (made.recipe ? recipeLabel(made.name) : itemLabel(made.name))].filter(Boolean).join(', ');
    }, [picture, chests, iconLabel, recipeLabel, itemLabel]);
    return <>
        {selection && <Typography variant="body2" sx={{ mb: 0.5 }}>
            Selected: {entityLabelIn(chests, selection.kind, selection.id)}.{selected !== undefined && ` Combinator ${selected.letter.letter}: ${selected.summary}.`}
        </Typography>}
        <LayoutEntityPicture scene={picture.scene} selection={keys} onSelectionChange={onPicked} labelOf={labelOf} tool={tool} layers={layers} height={height} zoom_slot={zoom_slot} />
        <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2.5, rowGap: 0.5, mt: 1 }} data-layout-legend>
            <CombinatorLegend combinators={combinators} selected={selected} onSelect={combinator => onSelectionChange({ kind: combinator.kind, id: combinator.ids[0] })} />
        </Box>
    </>;
}
