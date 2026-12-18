// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { show } from '../test/fixtures';
import { NumberField } from './NumberField';

it('exposes a named spinbutton with its help text, range and current value', async () => {
    const { user } = show(<NumberField label="Count" helper_text="Leave empty for automatic calculation." min={0} max={10} />);
    const input = screen.getByRole<HTMLInputElement>('spinbutton', {
        name: 'Count',
        description: 'Leave empty for automatic calculation.',
    });
    expect(input.labels?.[0]?.control).toBe(input);
    expect(input.getAttribute('aria-valuemin')).toBe('0');
    expect(input.getAttribute('aria-valuemax')).toBe('10');
    expect(input.hasAttribute('aria-valuenow')).toBe(false);
    await user.click(input);
    await user.keyboard('{End}{ArrowDown}');
    expect(input.value).toBe('9');
    expect(input.getAttribute('aria-valuenow')).toBe('9');
});
