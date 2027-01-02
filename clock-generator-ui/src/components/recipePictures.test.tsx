// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FilterItemPicker } from '@/controls/FilterItemPicker';
import { RichText } from './RichText';

/** The picture the picker shows for a name; with no names given, a button is named by its id */
const pictureOf = (id: string) => screen.getByRole('button', { name: id }).querySelector('img')?.getAttribute('src');

function openPicker(kind: 'item' | 'recipe', item_names: string[]) {
    render(<FilterItemPicker anchor={document.body} label="picker" kind={kind} item_names={item_names} onClose={() => {}} onApply={() => {}} />);
}

describe('recipe and item pictures', () => {
    it('shows the filling of a barrel for the recipe and the filled barrel for the item of that name', () => {
        openPicker('recipe', ['water-barrel', 'empty-water-barrel']);
        expect(pictureOf('water-barrel')).toBe('/icons/water-barrel-recipe.png');
        expect(pictureOf('empty-water-barrel')).toBe('/icons/empty-water-barrel.png');
        cleanup();
        openPicker('item', ['water-barrel', 'barrel']);
        expect(pictureOf('water-barrel')).toBe('/icons/water-barrel.png');
        expect(pictureOf('barrel')).toBe('/icons/barrel.png');
    });

    it('shows a recipe tag and an item tag of one name apart', () => {
        const { container } = render(<RichText text="[recipe=pentapod-egg] [item=pentapod-egg]" />);
        expect([...container.querySelectorAll('img')].map(img => img.getAttribute('src'))).toEqual(['/icons/pentapod-egg-recipe.png', '/icons/pentapod-egg.png']);
    });
});
