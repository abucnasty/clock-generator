import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BELT_PICKUP_LAYOUTS, pickupLaneLength, pickupTargetRadius } from './belt-pickup-layout';

// The Rust core (clock-generator-core) reads the pickup arm's target radius from a table instead of computing it: the
// radius takes trigonometry, and the core must give this file's doubles bit for bit. The table holds, for each layout,
// preferred lane and lane, the radius of every whole position the lane has. A change here that moves a radius fails
// this test; the table is then written again from these functions.
const TABLE = path.resolve(__dirname, '../../../clock-generator-core/data/pickup-radius.json');

/** A double as the table writes it: its bit pattern in hexadecimal */
function bitsOf(value: number): string {
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, value);
    return `0x${view.getBigUint64(0).toString(16).padStart(16, '0')}`;
}

describe("the Rust core's pickup radius table", () => {
    it('holds pickupTargetRadius of every layout, preferred lane, lane and whole position, bit for bit', () => {
        const table = JSON.parse(fs.readFileSync(TABLE, 'utf8')) as { layouts: { layout: string; radius: string[][][] }[] };
        const expected = BELT_PICKUP_LAYOUTS.map(layout => ({
            layout,
            radius: ([1, 2] as const).map(preferred => [1, 2].map(lane =>
                Array.from({ length: pickupLaneLength(layout, lane) * 256 }, (_, position) => bitsOf(pickupTargetRadius(layout, preferred, lane, position))))),
        }));
        expect(table.layouts).toEqual(expected);
    });
});
