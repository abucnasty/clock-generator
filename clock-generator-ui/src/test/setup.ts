import { afterEach } from 'vitest'

declare module 'vitest' {
    interface ProvidedContext {
        maintainer_glossary: string;
        fractional_loss: string;
    }
};

// Testing Library unmounts what a test rendered only where the test runs in a DOM; its own setup of React's act
// environment needs Vitest's globals, which this project does not turn on, so it is set here and React warns of an
// update outside act()
if (typeof document !== 'undefined') {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const { cleanup } = await import('@testing-library/react');
    afterEach(cleanup);
    await installIndexedComputedStyle();
}

async function installIndexedComputedStyle() {
    const [
        { default: CSSComputedStyle },
        PropertySymbol,
        { default: CSSRuleTypeEnum },
        { default: QuerySelector },
        { default: MediaQueryList },
        { default: WindowBrowserContext },
        { default: HTMLStyleElement },
        { default: CSSStyleSheet },
    ] = await Promise.all([
        import('happy-dom/lib/css/declaration/computed-style/CSSComputedStyle.js'),
        import('happy-dom/lib/PropertySymbol.js'),
        import('happy-dom/lib/css/CSSRuleTypeEnum.js'),
        import('happy-dom/lib/query-selector/QuerySelector.js'),
        import('happy-dom/lib/match-media/MediaQueryList.js'),
        import('happy-dom/lib/window/WindowBrowserContext.js'),
        import('happy-dom/lib/nodes/html-style-element/HTMLStyleElement.js'),
        import('happy-dom/lib/css/CSSStyleSheet.js'),
    ]);
    const proto = CSSComputedStyle.prototype as Record<string, unknown>;
    if (proto.__indexedComputedStyle) return;

    const originalGetStyleSheets = proto.getStyleSheets as (root: Node) => Array<{ cssRules: ArrayLike<Record<string, unknown>> }>;
    const originalParse = proto.parseCSSRules as (options: Record<string, unknown>) => void;

    let style_version = 0;
    const bump = () => { style_version++; };

    // Track every stylesheet creation / modification so the document-level CSS rule index stays exact without re-querying the DOM.
    const styleProto = HTMLStyleElement.prototype as Record<string | symbol, unknown>;
    for (const sym of [PropertySymbol.connectedToNode, PropertySymbol.disconnectedFromNode, PropertySymbol.childrenChanged]) {
        const orig = styleProto[sym] as ((...args: unknown[]) => unknown) | undefined;
        if (typeof orig === 'function') {
            styleProto[sym] = function (this: unknown, ...args: unknown[]) {
                bump();
                return orig.apply(this, args);
            };
        }
    }
    const sheetProto = CSSStyleSheet.prototype as Record<string, unknown>;
    for (const method of ['insertRule', 'deleteRule', 'replaceSync']) {
        const orig = sheetProto[method] as ((...args: unknown[]) => unknown) | undefined;
        if (typeof orig === 'function') {
            sheetProto[method] = function (this: unknown, ...args: unknown[]) {
                bump();
                return orig.apply(this, args);
            };
        }
    }

    interface RuleEntry {
        readonly index: number;
        readonly rule: Record<string, unknown>;
        readonly self_classes: string[] | null;
        readonly media_cond?: string;
    }
    interface RuleIndex {
        readonly by_self: Map<string, number[]>;
        readonly by_ancestor: Map<string, number[]>;
        readonly always: number[];
        readonly entries: RuleEntry[];
    }

    const CLASS_RE = /\.([A-Za-z0-9_-]+)/;
    const UNSAFE_RE = /[[(\\]/;

    function classifySelector(selector: string): { kind: 'self' | 'ancestor' | 'always'; classes: string[] } {
        if (UNSAFE_RE.test(selector)) return { kind: 'always', classes: [] };
        const branches = selector.split(',');
        const self_classes: string[] = [];
        const all_classes: string[] = [];
        let all_have_self = true;
        for (const raw of branches) {
            const branch = raw.trim();
            if (!branch) return { kind: 'always', classes: [] };
            const parts = branch.split(/[\s>+~]+/);
            const last = parts[parts.length - 1];
            const last_match = CLASS_RE.exec(last);
            if (last_match) {
                self_classes.push(last_match[1]);
                all_classes.push(last_match[1]);
            } else {
                all_have_self = false;
                if (/[+~]/.test(branch)) return { kind: 'always', classes: [] };
                let found: string | null = null;
                for (let i = parts.length - 2; i >= 0; i--) {
                    const m = CLASS_RE.exec(parts[i]);
                    if (m) { found = m[1]; break; }
                }
                if (!found) return { kind: 'always', classes: [] };
                all_classes.push(found);
            }
        }
        return all_have_self
            ? { kind: 'self', classes: self_classes.length === 1 ? self_classes : [...new Set(self_classes)] }
            : { kind: 'ancestor', classes: all_classes.length === 1 ? all_classes : [...new Set(all_classes)] };
    }

    function addStyleRule(entries: RuleEntry[], by_self: Map<string, number[]>, by_ancestor: Map<string, number[]>, always: number[], rule: Record<string, unknown>, media_cond?: string) {
        const i = entries.length;
        if (typeof rule.selectorText === 'string' && rule.selectorText) {
            const cls = classifySelector(rule.selectorText);
            if (cls.kind === 'self') {
                entries.push({ index: i, rule, self_classes: cls.classes, media_cond });
                for (const c of cls.classes) {
                    let list = by_self.get(c);
                    if (!list) { list = []; by_self.set(c, list); }
                    list.push(i);
                }
                return;
            }
            if (cls.kind === 'ancestor') {
                entries.push({ index: i, rule, self_classes: null, media_cond });
                for (const c of cls.classes) {
                    let list = by_ancestor.get(c);
                    if (!list) { list = []; by_ancestor.set(c, list); }
                    list.push(i);
                }
                return;
            }
        }
        entries.push({ index: i, rule, self_classes: null, media_cond });
        always.push(i);
    }

    function buildIndex(rules: ArrayLike<Record<string, unknown>>): RuleIndex {
        const by_self = new Map<string, number[]>();
        const by_ancestor = new Map<string, number[]>();
        const always: number[] = [];
        const entries: RuleEntry[] = [];
        for (let i = 0; i < rules.length; i++) {
            const rule = rules[i];
            if (rule.type === CSSRuleTypeEnum.styleRule) {
                addStyleRule(entries, by_self, by_ancestor, always, rule);
            } else if (rule.type === CSSRuleTypeEnum.mediaRule) {
                const cond = rule.conditionText as string;
                const inner = rule.cssRules as ArrayLike<Record<string, unknown>>;
                for (let j = 0; j < inner.length; j++) {
                    const child = inner[j];
                    if (child.type === CSSRuleTypeEnum.styleRule) {
                        addStyleRule(entries, by_self, by_ancestor, always, child, cond);
                    } else {
                        const idx = entries.length;
                        entries.push({ index: idx, rule: child, self_classes: null, media_cond: cond });
                        always.push(idx);
                    }
                }
            } else {
                const idx = entries.length;
                entries.push({ index: idx, rule, self_classes: null });
                always.push(idx);
            }
        }
        return { by_self, by_ancestor, always, entries };
    }

    const INDEXED_MARKER = Symbol('indexedRules');
    const root_cache = new WeakMap<Node, { version: number; adopted_len: number; sheets: [{ cssRules: { [INDEXED_MARKER]: RuleIndex } }] }>();
    const media_rule_index = new WeakMap<object, RuleIndex>();
    const media_cache = new WeakMap<object, Map<string, boolean>>();

    proto.getStyleSheets = function getMergedStyleSheets(this: unknown, root: Node & { adoptedStyleSheets?: unknown[] }) {
        if (!root) return [];
        const adopted_len = root.adoptedStyleSheets?.length ?? 0;
        const cached = root_cache.get(root);
        if (cached && cached.version === style_version && cached.adopted_len === adopted_len) {
            return cached.sheets;
        }
        const sheets = originalGetStyleSheets.call(this, root);
        const flat: Record<string, unknown>[] = [];
        for (let s = 0; s < sheets.length; s++) {
            const rules = sheets[s].cssRules;
            for (let r = 0; r < rules.length; r++) flat.push(rules[r]);
        }
        const idx = buildIndex(flat);
        const merged: [{ cssRules: { [INDEXED_MARKER]: RuleIndex } }] = [{ cssRules: { [INDEXED_MARKER]: idx } }];
        root_cache.set(root, { version: style_version, adopted_len, sheets: merged });
        return merged;
    };

    function classesOf(el: Element): string[] {
        const attr = el.getAttribute('class');
        if (!attr) return [];
        return attr.trim().split(/\s+/);
    }

    proto.parseCSSRules = function parseCSSRulesIndexed(this: { element: Record<symbol, unknown> }, options: {
        elements: Array<{ element: Element; cssTexts: Array<{ cssText: string; priorityWeight: number }> }>;
        scopeElements?: Array<{ element: Element }>;
        scopeElement?: { element: Element };
        hostElement?: { element: Element };
        cssRules: ArrayLike<Record<string, unknown>> & { [INDEXED_MARKER]?: RuleIndex };
    }) {
        if (!options.hostElement && !options.elements.length) return;
        const css_rules = options.cssRules;
        if (!css_rules) return;

        let index = css_rules[INDEXED_MARKER];
        if (!index) {
            if (css_rules.length === 0) return;
            index = media_rule_index.get(css_rules);
            if (!index || index.entries.length !== css_rules.length) {
                index = buildIndex(css_rules);
                media_rule_index.set(css_rules, index);
            }
        }
        if (index.entries.length === 0) return;

        const elem_classes: Set<string>[] = [];
        const all_elem_classes = new Set<string>();
        for (let i = 0; i < options.elements.length; i++) {
            const list = classesOf(options.elements[i].element);
            const set = new Set(list);
            elem_classes.push(set);
            for (let j = 0; j < list.length; j++) all_elem_classes.add(list[j]);
        }

        const candidate_set = new Set<number>(index.always);
        for (const c of all_elem_classes) {
            const bucket = index.by_self.get(c);
            if (bucket) for (let i = 0; i < bucket.length; i++) candidate_set.add(bucket[i]);
        }
        if (index.by_ancestor.size > 0) {
            const scope_classes = new Set<string>(all_elem_classes);
            if (options.scopeElements) {
                for (let i = 0; i < options.scopeElements.length; i++) {
                    const list = classesOf(options.scopeElements[i].element);
                    for (let j = 0; j < list.length; j++) scope_classes.add(list[j]);
                }
            } else if (options.elements.length > 0) {
                let cur: Node | null = options.elements[0].element.parentNode;
                while (cur && cur.nodeType === 1) {
                    const list = classesOf(cur as Element);
                    for (let j = 0; j < list.length; j++) scope_classes.add(list[j]);
                    cur = cur.parentNode;
                }
            }
            for (const c of scope_classes) {
                const bucket = index.by_ancestor.get(c);
                if (bucket) for (let i = 0; i < bucket.length; i++) candidate_set.add(bucket[i]);
            }
        }

        const candidates = [...candidate_set].sort((a, b) => a - b);
        const win = this.element[PropertySymbol.window] as Window;
        let win_media = media_cache.get(win);
        if (!win_media) { win_media = new Map(); media_cache.set(win, win_media); }
        const settings = new WindowBrowserContext(win).getSettings();
        const media_prefix = `${win.innerWidth}x${win.innerHeight}:${settings.device.prefersColorScheme}:${this.element[PropertySymbol.tagName] === 'HTML' ? 1 : 0}:`;

        const checkMedia = (cond: string): boolean => {
            const key = media_prefix + cond;
            let matched = win_media!.get(key);
            if (matched === undefined) {
                matched = new MediaQueryList({
                    window: win,
                    media: cond,
                    rootFontSize: this.element[PropertySymbol.tagName] === 'HTML' ? 16 : null,
                }).matches;
                win_media!.set(key, matched);
            }
            return matched;
        };

        for (let k = 0; k < candidates.length; k++) {
            const entry = index.entries[candidates[k]];
            if (entry.media_cond !== undefined && !checkMedia(entry.media_cond)) continue;
            const rule = entry.rule;
            if (rule.type === CSSRuleTypeEnum.styleRule) {
                const selector_text = rule.selectorText as string;
                if (!selector_text) continue;
                const req = entry.self_classes;
                for (let e = 0; e < options.elements.length; e++) {
                    if (req) {
                        const cs = elem_classes[e];
                        let has = false;
                        for (let r = 0; r < req.length; r++) {
                            if (cs.has(req[r])) { has = true; break; }
                        }
                        if (!has) continue;
                    }
                    const match = QuerySelector.matches(options.elements[e].element, selector_text, {
                        ignoreErrors: true,
                        scope: options.scopeElement?.element,
                    });
                    if (match) {
                        options.elements[e].cssTexts.push({
                            cssText: rule[PropertySymbol.cssText as unknown as string] as string,
                            priorityWeight: match.priorityWeight,
                        });
                    }
                }
            } else if (rule.type === CSSRuleTypeEnum.mediaRule) {
                if (checkMedia(rule.conditionText as string)) {
                    (proto.parseCSSRules as typeof parseCSSRulesIndexed).call(this, {
                        elements: options.elements,
                        scopeElements: options.scopeElements,
                        cssRules: rule.cssRules as ArrayLike<Record<string, unknown>>,
                        hostElement: options.hostElement,
                        scopeElement: options.scopeElement,
                    });
                }
            } else {
                originalParse.call(this, { ...options, cssRules: [rule] });
            }
        }
    };
    proto.__indexedComputedStyle = true;
}
