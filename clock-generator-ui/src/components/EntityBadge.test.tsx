// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { show } from '../test/fixtures';
import { EntityBadge } from './EntityBadge';

it.each(['small', 'medium'] as const)('keeps the entity number legible over a %s icon', size => {
    show(<EntityBadge id={42} size={size}><span /></EntityBadge>);
    const { color, backgroundColor } = getComputedStyle(screen.getByText('42'));
    expect(color).toBe('#fff');
    expect(backgroundColor).toBe('#1a1a1a');
});
