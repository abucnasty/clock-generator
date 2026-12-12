// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { show } from '../test/fixtures';
import { BuildPanel } from './BuildPanel';
import { BulkEditBar } from './BulkEditBar';

it('keeps the bulk editor under the section header when it changes height', () => {
    const filter = { section: 'all' as const, onSectionChange: vi.fn(), docked: false,
        counts: { machines: 0, drills: 0, storage: 0, inserters: 0 } };
    const { container } = show(<BuildPanel view="list" onViewChange={vi.fn()} {...filter}>
        <BulkEditBar selected={[]} total={0} priorityIds={[]} availableItems={[]} itemNames={[]}
            onSelectAll={vi.fn()} onClear={vi.fn()} onReturnFocus={vi.fn()} onApply={vi.fn()} />
    </BuildPanel>);
    const panel = container.querySelector('[data-build-anchor="build"]')!;
    const bulk = screen.getByRole('region', { name: 'Edit selected inserters' });
    expect.soft(getComputedStyle(panel).getPropertyValue('--build-panel-header-height')).toBe('40px');
    const rules = Array.from(document.styleSheets).flatMap(sheet => Array.from(sheet.cssRules));
    const stickyRule = rules.find((rule): rule is CSSStyleRule =>
        rule instanceof CSSStyleRule && rule.style.position === 'sticky' && bulk.matches(rule.selectorText));
    expect(stickyRule?.style.top).toBe('calc(var(--app-header-height) + var(--build-panel-header-height, 40px))');
});
