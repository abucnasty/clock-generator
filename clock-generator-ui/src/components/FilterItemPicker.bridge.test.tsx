// @vitest-environment happy-dom
import { screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { names, show } from '../test/fixtures';
import * as bridge from '../utils/itemBridge';
import { FilterItemPicker } from './FilterItemPicker';

vi.mock('../utils/itemBridge', async original => {
    const actual = await original<typeof bridge>();
    return { ...actual, refOfKey: vi.fn(actual.refOfKey) };
});

it('reads the keys it offers through the format-1 bridge, as it reads its first item', () => {
    show(<FilterItemPicker anchor={document.body} label="Choose an item" itemNames={['iron-ore/uncommon', 'iron-plate']}
        initialItem={{ name: 'iron-ore', quality: 'uncommon' }} onClose={() => {}} onApply={() => {}} />,
    { names: names({ 'iron-ore': 'Iron ore', 'iron-plate': 'Iron plate' }) });
    expect(vi.mocked(bridge.refOfKey).mock.calls.map(([key]) => key)).toEqual(expect.arrayContaining(['iron-ore/uncommon', 'iron-plate']));
    expect(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Uncommon iron ore' })).toHaveLength(1);
});
