// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { itemRef } from 'clock-generator/light';
import { expect, it } from 'vitest';
import { names, show } from '@/test/fixtures';
import { ImportSimplification } from './ImportSimplification';

it('names a single copy and keeps the fluid setpoint fraction in the import summary', () => {
    show(<ImportSimplification config={null} applied={{ changes: [], copies: 1,
        target: { item: itemRef('steam'), copies: 1, items_per_second: { numerator: 125, denominator: 3 } } }}
        onSimplify={() => {}} onRestore={() => {}} onRepeated={() => {}} />, { names: names({ steam: 'Steam' }) });
    expect(screen.getByText(/^Total output:/).textContent).toBe('Total output: 125/3 fluid/s steam across 1 copy.');
});

it.each([0.0012, 0.0099, 1.23456])('names the total output of repeated units as it is imported: %d', items_per_second => {
    show(<ImportSimplification config={null} applied={{ changes: [], copies: 2, target: { item: itemRef('steam'), copies: 2, items_per_second } }}
        onSimplify={() => {}} onRestore={() => {}} onRepeated={() => {}} />, { names: names({ steam: 'Steam' }) });
    expect(screen.getByText(/^Total output:/).textContent).toBe(`Total output: ${items_per_second} fluid/s steam across 2 copies.`);
});
