/**
 * Answers the computed style properties that the pages under test are asked for all the time: `display` and `visibility` for
 * accessible names, `pointer-events` for each click, `overflow` for popups, and the size of the box for MUI's multi-line
 * fields. For any of them happy-dom works out every property of the element and of each of its ancestors, and again after each
 * change of the page. Here the rules that name the property and match the element decide it, and what its parent has where it
 * is inherited. A value that needs more, such as a variable or a size in `rem`, still comes from happy-dom. The results are
 * kept as long as happy-dom keeps its own: until the page or a style sheet changes.
 *
 * Built for happy-dom 21.0 internals. Where a later release moves them, src/test/setup.ts goes on with happy-dom as it is.
 */
import CSSStyleDeclaration from 'happy-dom/lib/css/declaration/CSSStyleDeclaration.js';
import CSSComputedStyle from 'happy-dom/lib/css/declaration/computed-style/CSSComputedStyle.js';
import element_defaults from 'happy-dom/lib/css/declaration/computed-style/config/CSSComputedStyleElementDefault.js';
import inherited_properties from 'happy-dom/lib/css/declaration/computed-style/config/CSSComputedStyleInheritedProperties.js';
import CSSPropertyManager from 'happy-dom/lib/css/declaration/property-manager/CSSPropertyManager.js';
import CSSTextParser from 'happy-dom/lib/css/declaration/utilities/CSSTextParser.js';
import * as PropertySymbol from 'happy-dom/lib/PropertySymbol.js';

/** Each property answered here, with the word that every declaration of it has in its name, shorthands too */
const WORD_OF: Record<string, string> = {
    'display': 'display', 'visibility': 'visibility', 'width': 'width', 'box-sizing': 'box-sizing',
    'pointer-events': 'pointer-events', 'overflow': 'overflow', 'overflow-x': 'overflow', 'overflow-y': 'overflow',
    'padding-top': 'padding', 'padding-bottom': 'padding', 'border-top-width': 'border', 'border-bottom-width': 'border',
};
const WORDS = [...new Set(Object.values(WORD_OF))];

interface StyleDeclaration { getPropertyValue(name: string): string; [key: symbol]: unknown }
/** Happy-dom sets `result` to null when a node that lists it changes */
interface Kept<T> { result: T | null }

const { element: ELEMENT, computed: COMPUTED, cssText: CSS_TEXT, affectsCache: PAGE_CHANGES, affectsComputedStyleCache: SHEET_CHANGES } =
    PropertySymbol as unknown as Record<string, symbol>;
// as happy-dom has it: src/test/setup.ts replaces it by one that leaves out sheets by the classes of one element
const allSheetsOf = CSSComputedStyle.prototype['getStyleSheets'] as unknown as (page: Document) => CSSStyleSheet[];
type MatchedText = Record<'cssText', string> & Record<'priorityWeight', number>;
const inside = <T>(node: Node, key: symbol) => (node as unknown as Record<symbol, T>)[key];

/** The class that each branch of the selector needs on the element it styles, or `null` where a branch needs none */
function requiredClassesOf(selector: string): readonly string[] | null {
    let flat = '', depth = 0, quote = '';
    for (let i = 0; i < selector.length; i++) {
        const ch = selector[i];
        if (ch === '\\') return null;
        if (quote) { if (ch === quote) quote = ''; continue; }
        if (ch === '"' || ch === "'") { quote = ch; continue; }
        if (ch === '(' || ch === '[') { depth++; continue; }
        if (ch === ')' || ch === ']') { if (--depth < 0) return null; continue; }
        if (depth === 0) flat += ch;
    }
    if (depth !== 0 || quote) return null;
    const classes: string[] = [];
    for (const branch of flat.split(',')) {
        const match = /\.([A-Za-z_-][A-Za-z0-9_-]*)/.exec(branch.trim().split(/[\s>+~]+/).pop() ?? '');
        if (!match) return null;
        classes.push(match[1]);
    }
    return classes;
}

const sheet_classes = new WeakMap<CSSStyleSheet, { inner: CSSRule; classes: readonly string[] | null }>();
/** The classes of which an element needs one for the sheet's only rule to style it, or `null` where any element may match */
export function classesForSheet(sheet: CSSStyleSheet): readonly string[] | null {
    if (sheet.cssRules.length !== 1) return null;
    const top = sheet.cssRules[0];
    const inner = top.type === 4 && (top as CSSMediaRule).cssRules.length === 1 ? (top as CSSMediaRule).cssRules[0] : top;
    const cached = sheet_classes.get(sheet);
    if (cached && cached.inner === inner) return cached.classes;
    const classes = inner.type === 1 && (inner as CSSStyleRule).selectorText ? requiredClassesOf((inner as CSSStyleRule).selectorText) : null;
    sheet_classes.set(sheet, { inner, classes });
    return classes;
}

interface SheetFacts { rule: CSSRule; classes: readonly string[] | null; words: readonly string[]; scoped: boolean }
type SheetIndex = Record<string, { sheet: CSSStyleSheet; classes: readonly string[] | null }[]>;
const facts_of_sheet = new WeakMap<CSSStyleSheet, SheetFacts>();
const index_of_page = new WeakMap<Document, Kept<SheetIndex | 'happy-dom'>>();

const textOf = (rule: CSSRule): string => rule.type === CSSRule.STYLE_RULE ? inside<string>(rule as unknown as Node, CSS_TEXT)
    : [...(rule as Partial<CSSGroupingRule>).cssRules ?? []].map(textOf).join('');

/** What a sheet's rules set and style, kept while it has the same single rule, as each of Emotion's sheets does */
function factsOf(sheet: CSSStyleSheet): SheetFacts {
    const kept = sheet.cssRules.length === 1 ? facts_of_sheet.get(sheet) : undefined;
    if (kept?.rule === sheet.cssRules[0]) return kept;
    const rules = [...sheet.cssRules], text = rules.map(textOf).join('');
    const sets_all = /(^|[;\s])all\s*:/.test(text);
    const facts = { rule: rules[0], classes: classesForSheet(sheet), words: WORDS.filter(word => sets_all || text.includes(word)),
        scoped: rules.some(rule => rule.cssText.startsWith('@scope')) };
    facts_of_sheet.set(sheet, facts);
    return facts;
}

/** The sheets of the page that name each word, in their order; 'happy-dom' where a rule depends on more than the element */
function indexOf(page: Document): SheetIndex | 'happy-dom' {
    const kept = index_of_page.get(page)?.result;
    if (kept) return kept;
    const index: SheetIndex = Object.fromEntries(WORDS.map(word => [word, []]));
    let scoped = false;
    for (const sheet of allSheetsOf(page)) {
        const facts = factsOf(sheet);
        scoped ||= facts.scoped;
        for (const word of facts.words) index[word].push({ sheet, classes: facts.classes });
    }
    const entry = { result: scoped ? 'happy-dom' as const : index };
    index_of_page.set(page, entry);
    inside<Kept<unknown>[]>(page, SHEET_CHANGES).push(entry);
    return entry.result;
}

type Declarations = ReturnType<typeof CSSTextParser.parse>['rules'];
/** The declarations with the word in their name that match the element, in the order of the cascade */
function declarationsOf(element: Element, word: string, sheets: SheetIndex[string]): Declarations {
    const matched = { element, cssTexts: [] as MatchedText[] };
    for (const { sheet, classes } of sheets) {
        if (classes !== null && !classes.some(name => element.classList.contains(name))) continue;
        new CSSComputedStyle(element as never)['parseCSSRules']({ elements: [matched] as never, cssRules: sheet.cssRules as never });
    }
    const defaults = (element_defaults as Record<string, string | Record<string, string>>)[element.tagName];
    let text = typeof defaults === 'string' ? defaults
        : Object.keys(defaults ?? {}).filter(key => key === 'default' || (element as unknown as Record<string, unknown>)[key]).map(key => defaults[key]).join('');
    text += matched.cssTexts.sort((a, b) => a.priorityWeight - b.priorityWeight).map(it => it.cssText).join('') + (element.getAttribute('style') ?? '');
    return CSSTextParser.parse(text).rules.filter(({ name }) => name.includes(word) || name === 'all');
}

type Values = Record<string, CSSPropertyManager | 'happy-dom'>;
const values_of_element = new WeakMap<Element, Kept<Values>>();
/** What the element's rules set of the word's properties, an inherited one on top of what the parent has */
function valuesOf(element: Element, word: string): CSSPropertyManager | 'happy-dom' {
    let kept = values_of_element.get(element);
    if (!kept?.result) {
        kept = { result: {} };
        values_of_element.set(element, kept);
        for (let it: Element | null = element; it; it = it.parentElement) inside<Kept<unknown>[]>(it, PAGE_CHANGES).push(kept);
        inside<Kept<unknown>[]>(element.ownerDocument, SHEET_CHANGES).push(kept);
    }
    return kept.result![word] ??= workOut(element, word);
}
function workOut(element: Element, word: string): CSSPropertyManager | 'happy-dom' {
    const sheets = indexOf(element.ownerDocument);
    if (sheets === 'happy-dom') return sheets;
    const inherited = word in inherited_properties && element.parentElement ? valuesOf(element.parentElement, word) : null;
    if (inherited === 'happy-dom') return inherited;
    const declarations = declarationsOf(element, word, sheets[word]);
    if (inherited && declarations.length === 0) return inherited;
    const values = inherited?.clone() ?? new CSSPropertyManager();
    for (const { name, value, important } of declarations) {
        if (name === 'all' || value.includes('var(')) return 'happy-dom';
        if (value !== 'inherit' && (important || !values.get(name)?.important)) values.set(name, value, important);
    }
    return values;
}

/** The value of the property as the element's own rules give it, or `null` where happy-dom has to work it out */
export function ownValueOf(element: Element, property: string): string | null {
    const values = valuesOf(element, WORD_OF[property]);
    if (values === 'happy-dom') return null;
    const value = values.get(property)?.value ?? '';
    // happy-dom gives a size in pixels, which can depend on the font size of an ancestor or on the window
    return /[\d.](?!px|%)[a-z]/i.test(value) ? null : value;
}

export function installOwnStyle() {
    const keys = [ELEMENT, COMPUTED, CSS_TEXT, PAGE_CHANGES, SHEET_CHANGES];
    if (keys.some(key => typeof key !== 'symbol')) throw new Error('happy-dom has moved what this file reads');
    const proto = CSSStyleDeclaration.prototype as unknown as StyleDeclaration;
    const getPropertyValue = proto.getPropertyValue;
    proto.getPropertyValue = function (name) {
        const element = this[ELEMENT] as Element | null;
        if (element && this[COMPUTED] && name in WORD_OF && element.isConnected && element.getRootNode() === element.ownerDocument
            && !new CSSComputedStyle(element as never)['getCachedPropertyManager'](element as never)) {
            const value = ownValueOf(element, name);
            if (value !== null) return value;
        }
        return getPropertyValue.call(this, name);
    };
}
