import type { LayoutRoutePiece } from 'clock-generator/browser';
import type { Layout, LayoutBox, LayoutInserter, LayoutNotClocked, NO_ROW_STATUS } from '../utils/layoutOf';
import { footprintOf, sceneOfItems, type RoutePiece, type RouteScene, type SceneBox, type SceneInserter, type SceneItem, type SceneLine } from '../utils/layoutRouteScene';

interface LinePiece { entity_number: number; x: number; y: number; direction: number; shape: 'straight' | 'left' | 'right' | null }

export interface RouteSceneInput {
    pieces?: readonly RoutePiece[];
    lines: readonly (SceneLine & { pieces?: readonly LinePiece[] })[];
    entrances?: readonly number[];
    layout?: Pick<Layout, 'boxes' | 'inserters' | 'not_clocked'> & Partial<Pick<Layout, 'ground_inserters' | 'left_out_drills'>>;
    pictures?: ReadonlyMap<string, Pick<SceneBox, 'icon' | 'corner'>>;
    tints?: ReadonlyMap<string, number> | null;
    drills?: readonly { place: number; drill: number | null }[];
}

const placed = (thing: { x: number; y: number }) => Number.isFinite(thing.x) && Number.isFinite(thing.y);

const boxOf = (box: LayoutBox, tints: ReadonlyMap<string, number> | null | undefined, pictures: RouteSceneInput['pictures']): SceneBox => {
    const key = `${box.kind}:${box.id}`;
    const tint = tints?.get(key);
    const picture = pictures?.get(key);
    return { key, kind: box.kind, id: box.id, name: box.name, x: box.x, y: box.y, width: box.width, height: box.height, ...(tint === undefined ? {} : { tint }),
        icon: picture?.icon ?? box.name, ...(picture?.corner === undefined ? {} : { corner: picture.corner }) };
};

const noRowBoxOf = (no_row: keyof typeof NO_ROW_STATUS) => (box: LayoutNotClocked): SceneBox => ({
    key: `${no_row === 'drill' ? 'left-out-drill' : 'not-clocked'}:${box.entity_number}`, kind: 'not-clocked', no_row, id: box.number,
    name: box.name, x: box.x, y: box.y, width: box.width, height: box.height, icon: box.name, words: box.words,
});

/** Builds a synthetic RouteScene for canvas, belt-label and overlay unit tests. */
export function routeSceneOf({ pieces, lines, entrances = [], layout, tints, drills = [], pictures }: RouteSceneInput): RouteScene {
    const routed: RoutePiece[] = pieces !== undefined
        ? pieces.filter(placed)
        : lines.flatMap(line => (line.pieces ?? []).filter(placed).map((it): RoutePiece => ({
            entity_number: it.entity_number, line: line.first, kind: 'belt', x: it.x, y: it.y, width: 1, height: 1, direction: it.direction,
            ...(it.shape === null ? {} : { shape: it.shape }), reached: true,
        })));
    const boxes = [
        ...(layout?.boxes ?? []).filter(placed).map(box => boxOf(box, tints, pictures)),
        ...(layout?.not_clocked ?? []).filter(placed).map(noRowBoxOf('machine')),
        ...(layout?.left_out_drills ?? []).filter(placed).map(noRowBoxOf('drill')),
    ];
    const inserters = (layout?.inserters ?? []).filter(placed).map((it): SceneInserter => {
        const name = pictures?.get(`inserter:${it.id}`)?.icon;
        return name === undefined ? it : { ...it, name };
    });
    const ground_inserters = (layout?.ground_inserters ?? []).filter(it => placed(it.position));
    const items: SceneItem[] = [
        ...boxes.map((box): SceneItem => ({ kind: 'box', key: box.key, rect: footprintOf(box), box })),
        ...routed.map((it): SceneItem => ({ kind: 'piece', key: `piece:${it.entity_number}`, rect: footprintOf(it), piece: it })),
        ...inserters.map((it): SceneItem => {
            const tint = tints?.get(`inserter:${it.id}`);
            return { kind: 'inserter', key: `inserter:${it.id}`, rect: footprintOf({ x: it.x, y: it.y, width: 1, height: 1 }), inserter: it, ...(tint === undefined ? {} : { tint }) };
        }),
        ...ground_inserters.map((it): SceneItem => ({ kind: 'ground', key: `ground:${it.entity_number}`, rect: footprintOf({ ...it.position, width: 1, height: 1 }), ground: it })),
    ];
    const drill_places = new Map<number, number>();
    for (const drill of drills) if (drill.drill !== null) drill_places.set(drill.drill, drill.place);
    return sceneOfItems(items, { lines, entrances, drill_places });
}

/** A route piece of a synthetic paste: one belt tile facing `direction` unless the overrides say otherwise */
export const piece = (entity_number: number, x: number, y: number, direction: number, line: number, more: Partial<LayoutRoutePiece> = {}): LayoutRoutePiece => ({
    entity_number, name: 'transport-belt', line, kind: 'belt', x, y, width: 1, height: 1, direction, shape: 'straight', ...more,
});

export const machineBox = (id: number, x: number, y: number, size = 3): LayoutBox => ({
    kind: 'machine', id, name: 'assembling-machine-2', x, y, width: size, height: size, unsized: false, free_facing: false, same_place: [],
});

export const inserterAt = (id: number, x: number, y: number, direction: 0 | 4 | 8 | 12 = 0): LayoutInserter => ({
    number: id, id, x, y, direction, ends: [], same_place: [],
});

export const layoutWith = (boxes: LayoutBox[], inserters: LayoutInserter[] = []): Pick<Layout, 'boxes' | 'inserters' | 'not_clocked'> => ({ boxes, inserters, not_clocked: [] });

/**
 * A large synthetic paste of `belts` straight lines, each `length` pieces long and running east, with one machine and
 * inserters beside each: 640 belts and 12,000 entities by default. No real blueprint is read.
 */
export function largeRouteScene(belts = 640, total = 12_000) {
    const pieces: LayoutRoutePiece[] = [];
    const lines: { first: number; place: number }[] = [];
    const boxes: LayoutBox[] = [];
    const inserters: LayoutInserter[] = [];
    let next = 1;
    // each belt: `length` pieces, one machine and the rest of its share inserters, in a band 8 tiles high, 20 bands to a column
    const length = Math.floor((total / belts) * 0.6);
    for (let belt = 0; belt < belts; belt++) {
        const per_belt = Math.floor((total * (belt + 1)) / belts) - Math.floor((total * belt) / belts);
        const column = Math.floor(belt / 20), row = belt % 20;
        const left = column * (length + 6), top = row * 8;
        const first = next;
        lines.push({ first, place: belt + 1 });
        for (let tile = 0; tile < length; tile++) pieces.push(piece(next++, left + tile + 0.5, top + 0.5, 4, first));
        boxes.push(machineBox(belt + 1, left + 1.5, top + 4.5));
        const rest = per_belt - length - 1;
        for (let index = 0; index < rest; index++) {
            inserters.push(inserterAt(inserters.length + 1, left + (index % length) + 0.5, top + 1.5 + (index >= length ? 1 : 0)));
            next++;
        }
    }
    return { pieces, lines, layout: layoutWith(boxes, inserters), entities: pieces.length + boxes.length + inserters.length };
}

/** One call to the fake 2D context: its method (or `set:<property>`) and its arguments */
type PaintCall = [string, unknown[]];

/** A 2D context that keeps every call and property write, for a test of what a paint drew without a canvas */
export function recordingContext() {
    const calls: PaintCall[] = [];
    const state: Record<string, unknown> = { globalAlpha: 1, lineWidth: 1, fillStyle: '#000', strokeStyle: '#000', font: '10px sans-serif' };
    const context = new Proxy(state, {
        get(target, property: string) {
            if (property === 'calls') return calls;
            if (property in target) return target[property];
            if (property === 'measureText') return (text: string) => ({ width: text.length * 6 });
            return (...args: unknown[]) => { calls.push([property, args]); };
        },
        set(target, property: string, value) {
            target[property] = value;
            calls.push([`set:${property}`, [value]]);
            return true;
        },
    });
    return context as unknown as CanvasRenderingContext2D & { calls: PaintCall[] };
}

/** The straight segments a paint stroked, from each moveTo to the lineTo after it, in screen pixels */
export function strokedSegments(calls: readonly PaintCall[]) {
    const segments: { x0: number; y0: number; x1: number; y1: number }[] = [];
    let at: { x: number; y: number } | null = null;
    for (const [name, args] of calls) {
        if (name === 'beginPath') at = null;
        else if (name === 'moveTo') at = { x: args[0] as number, y: args[1] as number };
        else if ((name === 'lineTo' || name === 'quadraticCurveTo') && at !== null) {
            const x = (name === 'lineTo' ? args[0] : args[2]) as number, y = (name === 'lineTo' ? args[1] : args[3]) as number;
            segments.push({ x0: at.x, y0: at.y, x1: x, y1: y });
            at = { x, y };
        }
    }
    return segments;
}
