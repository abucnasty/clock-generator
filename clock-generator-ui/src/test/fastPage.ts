/**
 * Import this in a test that shows the whole page or a large dialog. It answers what React's libraries ask the DOM on every
 * render as a browser does, but without happy-dom's walk over the whole page:
 * - Emotion puts every style into the head. MUI looks for styles again for each multi-line field and each computed style.
 * - Popper reads `element.toString()`, for which happy-dom writes out the element's HTML instead of `[object HTMLElement]`.
 */
import { afterEach, expect } from 'vitest';

const SHEETS = 'style,link[rel="stylesheet"]';
const findAll = document.querySelectorAll.bind(document) as (selector: string) => NodeListOf<Element>;
const find = document.querySelector.bind(document) as (selector: string) => Element | null;
Object.assign(document, {
    querySelectorAll: (selector: string) => selector === SHEETS ? document.head.querySelectorAll(selector) : findAll(selector),
    querySelector: (selector: string) => selector.startsWith('style[data-emotion=') ? document.head.querySelector(selector) : find(selector),
});
Element.prototype.toString = function () { return Object.prototype.toString.call(this); };

// a style in the body would not be found
afterEach(() => { expect(document.body.querySelector(SHEETS)).toBeNull(); });
