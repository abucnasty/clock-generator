// @vitest-environment happy-dom
import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ScrollX } from './ScrollX';

it('uses the theme thumb colour for both standard and WebKit scrollbars', () => {
    const { container } = render(<ScrollX label="Timeline">Chart</ScrollX>);
    const box = container.firstElementChild!;
    const rules = Array.from(document.styleSheets).flatMap(sheet => Array.from(sheet.cssRules))
        .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule);
    const style = (suffix: string) => rules.find(rule =>
        Array.from(box.classList).some(name => rule.selectorText === `.${name}${suffix}`))?.style;

    expect(style('::-webkit-scrollbar-thumb')?.getPropertyValue('background-color')).toBe('var(--studio-thumb)');
    expect(style('::-webkit-scrollbar-thumb:hover')?.getPropertyValue('background-color')).toBe('var(--studio-detail)');
    expect(style('')?.getPropertyValue('scrollbar-color')).toBe('var(--studio-thumb) transparent');
});
