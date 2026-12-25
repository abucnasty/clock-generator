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
    const { default: react } = await import('react');
    const { cleanup } = await import('@testing-library/react');
    const { stopAnnouncer } = await import('@/utils/announcer');
    afterEach(() => {
        cleanup();
        // its timers would still run when the file's DOM is gone, and fail the run with "document is not defined"
        stopAnnouncer();
    });
    // after the cleanup above, so that its own check runs before it, on the page as the test left it
    await import('./fastPage');

    // React keeps a stack trace with each element it makes, up to 10,000 a second, for the "owner stack" of its warnings.
    // Counted as over that limit from the start, an element gets React's shared trace; a warning still names its components.
    const internals = (react as unknown as Record<string, object | undefined>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    if (internals && 'recentlyCreatedOwnerStacks' in internals) Object.defineProperty(internals, 'recentlyCreatedOwnerStacks', { get: () => Infinity, set: () => {} });

    // Built for happy-dom 21.0 internals: cache parsed MediaQueryItem lists (which read live window dimensions on
    // .matches()) and skip single-rule stylesheets whose required top-level subject class is absent from the element
    // and its ancestors. Happy-dom's own parseCSSRules() and QuerySelector still match every kept rule. If a later
    // happy-dom release moves or changes these internals, fall back cleanly to unpatched happy-dom.
    try {
        const { classesForSheet, installOwnStyle } = await import('./ownStyle');
        const [{ default: media_query_parser }, { default: css_computed_style }] = await Promise.all([
            import('happy-dom/lib/match-media/MediaQueryParser.js'),
            import('happy-dom/lib/css/declaration/computed-style/CSSComputedStyle.js'),
        ]);
        const proto = css_computed_style?.prototype as unknown as { element: Element; getStyleSheets?: (root: Node) => CSSStyleSheet[] } | undefined;
        if (typeof media_query_parser?.parse === 'function' && typeof proto?.getStyleSheets === 'function') {
            const parseMediaQuery = media_query_parser.parse.bind(media_query_parser);
            const parsed_media = new WeakMap<object, Map<string, ReturnType<typeof parseMediaQuery>>>();
            media_query_parser.parse = (options) => {
                let by_query = parsed_media.get(options.window);
                if (!by_query) { by_query = new Map(); parsed_media.set(options.window, by_query); }
                const key = `${options.rootFontSize ?? ''}\0${options.mediaQuery}`;
                let items = by_query.get(key);
                if (!items) { items = parseMediaQuery(options); by_query.set(key, items); }
                return items;
            };

            const getStyleSheets = proto.getStyleSheets;
            proto.getStyleSheets = function (root: Node) {
                const sheets = getStyleSheets.call(this, root);
                if (sheets.length < 16 || root !== this.element.ownerDocument || this.element.getRootNode() !== root) return sheets;
                const present = new Set<string>();
                for (let el: Element | null = this.element; el; el = el.parentElement) {
                    const raw = el.getAttribute('class');
                    if (raw) for (const token of raw.split(/\s+/)) if (token) present.add(token);
                }
                return sheets.filter(sheet => { const needed = classesForSheet(sheet); return needed === null || needed.some(name => present.has(name)); });
            };
        }
        installOwnStyle();
    } catch {
        // Fall back to unpatched happy-dom when private internals move in a future upgrade.
    }
}
