// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { show } from '../test/fixtures';
import { RefusedConfigDialog } from './RefusedConfigDialog';

it('names the 0.34.0 cutoff when it refuses an older configuration', () => {
    show(<RefusedConfigDialog refused={{ kind: 'old' }} onPaste={vi.fn()} onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'This configuration is no longer supported' });
    expect(dialog.textContent).toContain('before 0.34.0');
});
