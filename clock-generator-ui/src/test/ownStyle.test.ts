// @vitest-environment happy-dom
import CSSComputedStyle from 'happy-dom/lib/css/declaration/computed-style/CSSComputedStyle.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ownValueOf } from './ownStyle';

const PROPERTIES = ['display', 'visibility', 'pointer-events', 'overflow', 'overflow-x', 'overflow-y', 'width', 'box-sizing', 'padding-top', 'padding-bottom', 'border-top-width', 'border-bottom-width'];

/** What happy-dom works out by itself, from every rule of the page */
const fullValueOf = (element: Element, property: string) =>
    (new CSSComputedStyle(element as never).getComputedStyle().get(property) as { value: string } | null)?.value ?? '';
const byId = (id: string) => document.getElementById(id)!;

function show(css: string[], html: string) {
    document.head.innerHTML = css.map(rule => `<style>${rule}</style>`).join('');
    document.body.innerHTML = html;
}
/** Each property of each element as happy-dom gives it, first asked through `getComputedStyle` */
function expectAsHappyDom() {
    for (const element of document.querySelectorAll('body, body *')) {
        const shown = PROPERTIES.map(property => [property, getComputedStyle(element).getPropertyValue(property)]);
        expect(Object.fromEntries(shown), element.outerHTML).toEqual(Object.fromEntries(PROPERTIES.map(property => [property, fullValueOf(element, property)])));
    }
}

afterEach(() => { document.head.innerHTML = ''; document.body.innerHTML = ''; vi.restoreAllMocks(); });

describe('the computed style answered without the rest of the page', () => {
    it.each([
        ['the later of two rules, and the stronger one', ['.a{display:flex;padding:4px 2px}', '.a{display:grid}', '#x.a{display:inline}', '.a{overflow:hidden auto}'], '<p id="x" class="a">x</p><p class="a">y</p>'],
        ['an important rule against a style attribute', ['.a{display:none!important;width:3px}'], '<p class="a" style="display:block;width:7px">x</p>'],
        ['what is inherited, and what is not', ['.a{visibility:hidden;pointer-events:none;display:flex}', '.b{visibility:visible}'], '<div class="a"><p>x</p><p class="b"><b>y</b></p></div>'],
        ['an important value of the parent', ['.a{visibility:hidden!important}', '.b{visibility:visible}'], '<div class="a"><p class="b">x</p></div>'],
        ['the defaults of an element', [], '<button>x</button><span>y</span><textarea></textarea><svg></svg>'],
        ['rules by parent, state and place', ['.a .b{display:none}', '.c:first-child{display:flex}', 'p:not(.b){overflow:scroll}'], '<div class="a"><p class="b">x</p></div><div><i class="c">y</i><i class="c">z</i></div>'],
        ['a rule for some window sizes', ['@media (min-width:1px){.a{display:flex}}', '@media (min-width:99999px){.a{display:none}}'], '<p class="a">x</p>'],
        ['borders and boxes', ['.a{border:2px solid red;box-sizing:border-box;width:100%}', '.b{border-width:1px 2px 3px 4px}'], '<p class="a">x</p><p class="b">y</p>'],
        ['sizes that depend on a font or the window', ['.a{font-size:20px}', '.b{padding:2em 1rem;width:50vw}'], '<div class="a"><p class="b">x</p></div>'],
        ['a variable', ['.a{--shown:none}', '.b{display:var(--shown)}'], '<div class="a"><p class="b">x</p></div>'],
        ['a rule on all properties', ['.a{display:flex;all:unset}'], '<p class="a">x</p>'],
        ['a rule with a scope', ['@scope (.a){.b{display:none}}'], '<div class="a"><p class="b">x</p></div><p class="b">y</p>'],
    ])('is that of happy-dom for %s', (_name, css, html) => {
        show(css, html);
        expectAsHappyDom();
    });

    it('follows a class, a style attribute, a move and a new, changed or removed sheet', () => {
        show(['.off{display:none}', '.off .in{visibility:hidden}'], '<div id="outer"><p id="x" class="in">x</p></div><div id="other" class="off"></div>');
        const shown = () => [getComputedStyle(byId('outer')).display, getComputedStyle(byId('x')).visibility, getComputedStyle(byId('x')).display];
        expect(shown()).toEqual(['block', '', 'block']);
        byId('outer').className = 'off';
        expect(shown()).toEqual(['none', 'hidden', 'block']);
        byId('outer').className = '';
        expect(shown()).toEqual(['block', '', 'block']);
        byId('x').setAttribute('style', 'display: flex');
        expect(shown()[2]).toBe('flex');
        byId('other').append(byId('x'));
        expect(shown()[1]).toBe('hidden');
        const sheet = document.createElement('style');
        document.head.append(sheet);
        sheet.append('.in{display:grid!important}');
        expect(shown()[2]).toBe('grid');
        sheet.textContent = '.in{display:table!important}';
        expect(shown()[2]).toBe('table');
        sheet.remove();
        expect(shown()[2]).toBe('flex');
        expectAsHappyDom();
    });

    it('does not ask happy-dom for a plain value, and does for one it cannot give', () => {
        show(['.a{display:flex}', '.b{padding:2rem}', '.c{display:var(--shown)}'], '<p id="a" class="a"></p><p id="b" class="b"></p><p id="c" class="c"></p>');
        const full = vi.spyOn(CSSComputedStyle.prototype, 'getComputedStyle');
        expect(getComputedStyle(byId('a')).display).toBe('flex');
        expect(full).not.toHaveBeenCalled();
        expect(ownValueOf(byId('b'), 'padding-top')).toBeNull();
        expect(ownValueOf(byId('c'), 'display')).toBeNull();
        expect(getComputedStyle(byId('b')).paddingTop).toBe('32px');
        expect(full).toHaveBeenCalled();
    });
});
