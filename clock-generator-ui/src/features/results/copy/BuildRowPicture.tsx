import { Box } from '@mui/material';
import { useMemo, useState } from 'react';
import { LayoutEntityPicture } from '@/components/LayoutEntityPicture';
import type { BuildPicture } from '@/utils/layoutBuildPicture';
import { dimmedLayer, numbersLayer, outlinesLayer } from '@/utils/layoutClockLayers';
import { DEFAULT_LOOK, type PictureLook } from '@/utils/layoutLook';

/** The room of a diagram in the wiring reference, and no more than so many pixels a tile, so that a small build is not drawn huge */
const MAX_WIDTH_PX = 840, MAX_HEIGHT_PX = 420, MAX_TILE_PX = 48;
/** The room round the build at Fit, in tiles */
const MARGIN = 2;
const NOTHING: ReadonlySet<string> = new Set();
/** The build is only the place of the row here: nothing on its belts */
const LOOK: PictureLook = { ...DEFAULT_LOOK, belts: { ...DEFAULT_LOOK.belts, items: false, numbers: false } };

/** The build with what one combinator switches on outlined in its colour and all else paler. It is a picture to look at: no pointer, wheel or key reaches it */
export function BuildRowPicture({ picture, kind, ids, colour, label }: {
    picture: BuildPicture; kind: 'inserter' | 'drill'; ids: readonly number[]; colour: string; label: string;
}) {
    const { bounds } = picture.scene;
    const layers = useMemo(() => {
        const rows = new Set(ids.map(id => `${kind}:${id}`));
        return [dimmedLayer(picture, rows), outlinesLayer(picture, rows, colour), numbersLayer(picture, NOTHING, rows)];
    }, [picture, kind, ids, colour]);
    // the zoom buttons are given a place that is not on the page
    const [nowhere] = useState(() => document.createElement('div'));
    if (bounds === null) return null;
    const width = bounds.max_x - bounds.min_x + MARGIN, height = bounds.max_y - bounds.min_y + MARGIN;
    const tile = Math.min(MAX_TILE_PX, MAX_WIDTH_PX / width, MAX_HEIGHT_PX / height);
    return <Box role="img" aria-label={label} data-row-picture="" sx={{ width: width * tile, maxWidth: '100%' }}>
        <div inert>
            <LayoutEntityPicture scene={picture.scene} selection={NOTHING} onSelectionChange={() => {}} labelOf={() => ''} layers={layers} look={LOOK} height={height * tile} zoom_slot={nowhere} />
        </div>
    </Box>;
}
