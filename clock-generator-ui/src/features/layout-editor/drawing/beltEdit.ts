import { drawBelt, editInOneStep, type LayoutEdit } from 'clock-generator/light';
import type { Editor } from '../editorPart';
import type { DrawnPiece, Underground } from './beltPlan';
import { stepped } from './dragWay';
import { takePlace, type Replacement } from './takePlace';

/** The belt that is drawn */
export interface BeltInHand { name: string; quality?: string }

/** The belts one after another, each run up to an end of an underground belt */
function runsOf(pieces: readonly DrawnPiece[]): DrawnPiece[][] {
    const runs: DrawnPiece[][] = [[]];
    for (const piece of pieces) {
        if (piece.kind === 'belt') runs.at(-1)!.push(piece);
        else runs.push([]);
    }
    return runs.filter(run => run.length > 0);
}

/** What a drag places, as one edit; null where all of it stands there already */
export function editOf(pieces: readonly DrawnPiece[], { name, quality }: BeltInHand, underground: Underground | null, editor: Pick<Editor, 'facts' | 'entities' | 'entityOf'>): LayoutEdit | null {
    const { entityOf } = editor;
    const isThere = ({ kind, over, way }: DrawnPiece) => kind === 'belt' && over.length === 1 && over.every(number => {
        const entity = entityOf(number);
        return entity?.prototype === name && (entity.quality ?? 'normal') === (quality ?? 'normal') && (entity.placed.direction ?? 0) === way;
    });
    if (pieces.every(isThere)) return null;
    const belts = runsOf(pieces).flatMap(run => {
        const { tile, way, from } = run.at(-1)!;
        const whole = drawBelt(name, run.map(piece => piece.tile), { quality, direction: way });
        // the edit has the last belt face as the one before it
        return run.length > 1 && from !== way ? [whole, drawBelt(name, [tile], { quality, direction: way })] : [whole];
    });
    const ends = pieces.flatMap(({ kind, tile, way, over }, index): Replacement[] => {
        if (kind === 'belt') return [];
        const beside = pieces[index + (kind === 'input' ? -1 : 1)];
        const next = stepped(tile, way, kind === 'input' ? -1 : 1);
        return [{
            entity: { name: underground!.name, position: { x: tile.x + 0.5, y: tile.y + 0.5 }, type: kind, ...(way !== 0 && { direction: way }), ...(quality !== undefined && { quality }) }, over,
            joined: beside?.kind === 'belt' && beside.tile.x === next.x && beside.tile.y === next.y && over.every(number => (entityOf(number)?.placed.direction ?? 0) === way),
        }];
    });
    return editInOneStep([...belts, ...(ends.length > 0 ? takePlace(editor, ends, pieces.map(({ tile }) => tile)).edits : [])]);
}
