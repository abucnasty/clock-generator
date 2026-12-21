// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FactorioIcon, ItemIcon } from './FactorioIcon';

describe('FactorioIcon', () => {
    it('keeps the quality pip when an item sprite fails to load', () => {
        const { container } = render(<ItemIcon item={{ name: 'iron-plate', quality: 'uncommon' }} size={28} fallback="IP" />);
        fireEvent.error(screen.getByAltText('Uncommon iron-plate'));
        expect(screen.getByText('IP')).toBeDefined();
        expect(container.querySelector('img[src$="/badge-uncommon.png"]')).not.toBeNull();
    });

    it('shows the picture of its name for any other recipe', () => {
        render(<FactorioIcon name="iron-ore-melting" recipe alt="melting" />);
        expect(screen.getByAltText('melting').getAttribute('src')).toBe('/icons/iron-ore-melting.png');
    });
});
