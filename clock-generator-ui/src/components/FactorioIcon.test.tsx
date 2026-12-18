// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FactorioIcon } from './FactorioIcon';
import { ItemIcon } from './ItemIcon';
import { FilterItemPicker } from './FilterItemPicker';
import { RichText } from './RichText';
import { ContentIcons } from './RouteIdentity';

/** The picture the picker shows for a name; with no names given, a button is named by its id */
const pictureOf = (id: string) => screen.getByRole('button', { name: id }).querySelector('img')?.getAttribute('src');

function openPicker(kind: 'item' | 'recipe', item_names: string[]) {
    render(<FilterItemPicker anchor={document.body} label="picker" kind={kind} item_names={item_names} onClose={() => {}} onApply={() => {}} />);
}

describe('FactorioIcon', () => {
    it('keeps the quality pip when an item sprite fails to load', () => {
        const { container } = render(<ItemIcon item={{ name: 'iron-plate', quality: 'uncommon' }} size={28} fallback="IP" />);
        fireEvent.error(screen.getByAltText('Uncommon iron-plate'));
        expect(screen.getByText('IP')).toBeDefined();
        expect(container.querySelector('img[src$="/badge-uncommon.png"]')).not.toBeNull();
    });

    it('shows the filling of a barrel for the recipe and the filled barrel for the item of that name', () => {
        openPicker('recipe', ['water-barrel', 'empty-water-barrel']);
        expect(pictureOf('water-barrel')).toBe('/icons/water-barrel-recipe.png');
        expect(pictureOf('empty-water-barrel')).toBe('/icons/empty-water-barrel.png');
        cleanup();
        openPicker('item', ['water-barrel', 'barrel']);
        expect(pictureOf('water-barrel')).toBe('/icons/water-barrel.png');
        expect(pictureOf('barrel')).toBe('/icons/barrel.png');
    });

    it('shows the picture of its name for any other recipe', () => {
        render(<FactorioIcon name="iron-ore-melting" recipe alt="melting" />);
        expect(screen.getByAltText('melting').getAttribute('src')).toBe('/icons/iron-ore-melting.png');
    });

    it('shows a machine by the recipe and a belt by the item of one name', () => {
        const picture = (type: 'machine' | 'belt') => render(<ContentIcons option={{ type, id: 1, label: type, icon: '', ingredient_icons: ['water-barrel'] }} />)
            .container.querySelector('img')?.getAttribute('src');
        expect(picture('machine')).toBe('/icons/water-barrel-recipe.png');
        expect(picture('belt')).toBe('/icons/water-barrel.png');
    });

    it('shows a recipe tag and an item tag of one name apart', () => {
        const { container } = render(<RichText text="[recipe=pentapod-egg] [item=pentapod-egg]" />);
        expect([...container.querySelectorAll('img')].map(img => img.getAttribute('src'))).toEqual(['/icons/pentapod-egg-recipe.png', '/icons/pentapod-egg.png']);
    });
});
