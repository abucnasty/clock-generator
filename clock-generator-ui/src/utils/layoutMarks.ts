import type { Layout, LayoutBeltTile, LayoutInserter } from './layoutOf';
import { LAYOUT_TILE_PX as PX } from './layoutBounds';

/** A rectangle of the picture, in its units (pixels at zoom 1) */
export interface Box { x: number; y: number; width: number; height: number }

export const px = (tiles: number) => tiles * PX;

/** The height of an inserter's number badge and of a combinator's tag */
export const MARK_HEIGHT = 15;

/** Where an inserter's number badge is, with the matching inserter's number beside it, in picture units */
export function badgeBox(inserter: LayoutInserter, twins: readonly number[] | undefined): Box & { badge_width: number } {
    const badge_width = 8 + String(inserter.number).length * 7;
    const twin_width = twins !== undefined && twins.length > 0 ? 2 + 5.8 * `=${twins.join(',')}`.length : 0;
    return { x: px(inserter.x) - PX * 0.5 - badge_width * 0.45, y: px(inserter.y) - PX * 0.5 - 6, width: badge_width + twin_width, height: MARK_HEIGHT, badge_width };
}

export const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

/**
 * The label of a belt tile ("b4"), at the corner of its tile that no inserter number covers: the badge of an inserter next to
 * the tile reaches over the tile's own corner, so the four corners are tried and the one with the least cover is taken
 */
function beltLabelAt(tile: LayoutBeltTile, covers: readonly Box[]): { x: number; y: number; width: number } {
    const width = 5.4 * `b${tile.belt_id}`.length + 2, height = 9;
    const left = px(tile.x - 0.5), top = px(tile.y - 0.5);
    const corners = [[left + 2, top + PX - 3], [left + PX - 2 - width, top + PX - 3], [left + PX - 2 - width, top + 9], [left + 2, top + 9]];
    const covered = (corner: number[]) => covers.reduce((sum, box) => sum + overlap({ x: corner[0], y: corner[1] - height + 1, width, height }, box), 0);
    const [x, y] = corners.reduce((best, corner) => (covered(corner) < covered(best) ? corner : best));
    return { x, y, width };
}

/** The box a belt label takes (its `y` is its baseline) */
const beltLabelBox = (label: { x: number; y: number; width: number }): Box => ({ x: label.x, y: label.y - 8, width: label.width, height: 9 });

/** The width of a combinator's tag, from its letters: the same as a number badge of as many characters */
const tagWidth = (letter: string): number => 8 + letter.length * 7;

/** What a combinator's tag is placed beside: the number badge of an inserter, or of a drill's box, and the letter it carries */
interface TagWish {
    /** "inserter:5", "drill:2" */
    key: string;
    letter: string;
    /** The badge the tag stands after */
    badge: Box;
}

/**
 * Where each tag goes: after its badge, else the first place around the badge that no number badge, belt label or earlier
 * tag covers, else the one that covers least. The tags are placed in the order given, so the same build gives the same places.
 */
function placeTags(wishes: readonly TagWish[], obstacles: readonly Box[]): Map<string, Box> {
    const placed = new Map<string, Box>();
    const taken = [...obstacles];
    for (const wish of wishes) {
        const width = tagWidth(wish.letter), { badge } = wish, gap = 2, step = MARK_HEIGHT + 2;
        const candidates: Box[] = [
            [badge.x + badge.width + gap, badge.y],
            [badge.x - width - gap, badge.y],
            [badge.x, badge.y - step],
            [badge.x + badge.width + gap, badge.y + step],
            [badge.x, badge.y + step],
            [badge.x + badge.width + gap, badge.y - step],
            [badge.x - width - gap, badge.y + step],
            [badge.x - width - gap, badge.y - step],
            [badge.x + badge.width + gap + width + gap, badge.y],
            [badge.x, badge.y + 2 * step],
            [badge.x, badge.y - 2 * step],
        ].map(([x, y]) => ({ x, y, width, height: MARK_HEIGHT }));
        const cover = (box: Box) => taken.reduce((sum, other) => sum + overlap(box, other), 0);
        const best = candidates.find(box => cover(box) === 0) ?? candidates.reduce((least, box) => (cover(box) < cover(least) ? box : least));
        placed.set(wish.key, best);
        taken.push(best);
    }
    return placed;
}

/** The corner badge of a box (machine, drill, chest), where its number is drawn: the badge's width is the number's */
function boxBadge(box: { x: number; y: number; width: number; height: number; free_facing: boolean; unsized: boolean }, id: number): Box {
    const small = box.free_facing || box.unsized;
    const span = small ? 1 : box.width, span_height = small ? 1 : box.height;
    return { x: px(box.x - span / 2) + 2, y: px(box.y - span_height / 2) + 2, width: Math.max(12, 6.2 * String(id).length + 8), height: MARK_HEIGHT };
}

/** Everything the picture writes over the build: the badges, the belt labels and the tags, as boxes */
export interface LayoutMarks {
    ground_badges: Box[];
    belt_labels: Box[];
    tags: Map<string, Box>;
}

/** Keep the omitted inserters' numbers near their bodies and clear of the existing numbers. */
function groundBadgesOf(layout: Layout, obstacles: readonly Box[]): Box[] {
    if (layout.ground_inserters.length === 0) return [];
    const taken = [...obstacles, ...layout.ground_inserters.map(({ position }) => ({
        x: px(position.x) - 11, y: px(position.y) - 11, width: 22, height: 22,
    }))];
    return layout.ground_inserters.map(({ position, entity_number }) => {
        const x = px(position.x), y = px(position.y);
        const width = 8 + String(entity_number).length * 7, height = MARK_HEIGHT, gap = 2;
        const candidates = [
            { x: x - width / 2, y: y - 11 - height - gap },
            { x: x - width / 2, y: y + 11 + gap },
            { x: x + 11 + gap, y: y - height / 2 },
            { x: x - 11 - gap - width, y: y - height / 2 },
        ].map(corner => ({ ...corner, width, height }));
        const badge = candidates.find(candidate => taken.every(other => overlap(candidate, other) === 0)) ?? candidates[0];
        // When all four sides are crowded, move up only past the marks that cover this badge.
        let covering = taken.filter(other => overlap(badge, other) > 0);
        while (covering.length > 0) {
            badge.y = Math.min(...covering.map(other => other.y)) - height - gap;
            covering = taken.filter(other => overlap(badge, other) > 0);
        }
        taken.push(badge);
        return badge;
    });
}

/**
 * The marks of a picture. `lettered` is the letter of each inserter ("inserter:5") and drill ("drill:2") of a clock that is
 * current for the build; without it the inserters carry the matching inserter's number (`twins`) and no tag is placed.
 */
export function layoutMarks(layout: Layout, twins: ReadonlyMap<number, number[]> | undefined, lettered: ReadonlyMap<string, string> | null): LayoutMarks {
    const badges = layout.inserters.map(inserter => badgeBox(inserter, lettered === null ? twins?.get(inserter.id) : undefined));
    const box_badges = lettered !== null || layout.ground_inserters.length > 0 ? layout.boxes.map(box => boxBadge(box, box.id)) : [];
    const ground_badges = groundBadgesOf(layout, [...badges, ...box_badges]);
    const all_inserter_badges = [...badges, ...ground_badges];
    const belt_labels = layout.belt_tiles.map(tile => beltLabelBox(beltLabelAt(tile, all_inserter_badges)));
    const tags = new Map<string, Box>();
    if (lettered !== null) {
        const inserter_wishes = layout.inserters.flatMap((inserter, index) => {
            const key = `inserter:${inserter.number}`, letter = lettered.get(key);
            return letter === undefined ? [] : [{ key, number: inserter.number, letter, badge: badges[index] }];
        });
        const drill_wishes = layout.boxes.flatMap((box, index) => {
            const key = `drill:${box.id}`, letter = box.kind === 'drill' ? lettered.get(key) : undefined;
            return letter === undefined ? [] : [{ key, number: box.id, letter, badge: box_badges[index] }];
        });
        // by number, the inserters and then the drills, so that the same build always gives the same places
        const byNumber = (a: { number: number }, b: { number: number }) => a.number - b.number;
        const wishes: TagWish[] = [...inserter_wishes.sort(byNumber), ...drill_wishes.sort(byNumber)];
        for (const [key, box] of placeTags(wishes, [...all_inserter_badges, ...box_badges, ...belt_labels])) tags.set(key, box);
    }
    return { ground_badges, belt_labels, tags };
}
