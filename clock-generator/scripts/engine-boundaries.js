const { isBuiltin } = require("node:module");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const browserEntries = ["browser", "light", "worker-engine", "search-route"];
const root = path.resolve(__dirname, "..");
const project = path.resolve(process.argv[2] ?? "tsconfig.build.json");
const { config, error } = ts.readConfigFile(project, ts.sys.readFile);
if (error) throw Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
const { fileNames, options } = ts.parseJsonConfigFileContent(config, ts.sys, path.dirname(project));
const relative = file => path.relative(root, file).split(path.sep).join("/");
const privateSearch = /(?:^|\/)crafting\/(?:rank\b|search\/(?:rank\b|ordinary\/(?:gates|planner|resume|stages)\b|models\/|verification\/eligibility\b))/;
// Scripts name compiled files without the dist prefix.
const nodeHost = /^(?:(?:src|dist)\/)?node\//;
const privateNodeHost = /^(?:(?:src|dist)\/)?node\/(?!index(?:\.d)?(?:\.[jt]s)?$)/;
const imports = file => ts.preProcessFile(fs.readFileSync(file, "utf8"), true, true).importedFiles.map(item => item.fileName);

function check(from, to) {
    if (/^(?:src|dist)\//.test(from) && /(^|\/)clock-generator-ui\//.test(to)) {
        throw Error("Engine depends on UI: " + from + " → " + to);
    }
    const owner = /^(?:src|dist)\/crafting\/search\/(?!node-)/.test(from);
    if (!owner && privateSearch.test(to)) throw Error("Use the Search entry: " + from + " → " + to);
    if (!nodeHost.test(from) && privateNodeHost.test(to)) throw Error("Use the Node entry: " + from + " → " + to);
}

// Assessment judges values that the runs give it. At run time it loads only its own modules and item references,
// so any module can ask for a verdict without an import cycle. Type-only imports are erased and stay allowed.
function checkAssessment(from, to) {
    if (/^dist\/crafting\/assessment\//.test(from) && !/^dist\/(?:crafting\/assessment\/|data\/item-ref$)/.test(to)) {
        throw Error("Assessment loads a module at run time: " + from + " → " + to);
    }
}

// The records of a saved build stand below all that calculates with them. Each layer knows the ones before it, the values of a
// configuration and the game data, also by type. docs/maintainer/entity-records.md says what each layer is for.
const recordLayers = [
    { name: "The record of an entity", files: /^src\/entities\/(?:record\/|[^/]+\/record\.ts$)/ },
    { name: "src/blueprint-io/", files: /^src\/blueprint-io\// },
    { name: "src/build/", files: /^src\/build\/(?!edits\/)/ },
    // an edit also asks how the belts of the import join and what its inserters reach; those files load no game data
    { name: "src/build/edits/", files: /^src\/build\/edits\//, also: /^src\/import\/(?:belt-lines|inserter-ends|outcome|world)\.ts$/ },
];
const belowRecords = /^(?:src\/(?:common|config|data)\/|.*node_modules\/|zod$)/;
function checkRecords(from, to) {
    const layer = recordLayers.findIndex(({ files }) => files.test(from));
    if (layer < 0 || belowRecords.test(to) || recordLayers[layer].also?.test(to) || recordLayers.slice(0, layer + 1).some(({ files }) => files.test(to))) return;
    throw Error(recordLayers[layer].name + " may not import this: " + from + " → " + to);
}

// A paste and a saved build take one way to their rows, src/resolve/. It knows neither what reads a saved build nor the entry of
// the import, and of the import only that entry asks it, so no step can call back into it. docs/maintainer/entity-records.md has the way.
function checkResolve(from, to) {
    const above = /^src\/resolve\//.test(from) && /^src\/(?:layout-build|stored-build|browser|light)\/|^src\/import\/index\.ts$/.test(to);
    const below = /^src\/import\/(?!index\.ts$)/.test(from) && /^src\/resolve\//.test(to);
    if (above || below) throw Error((above ? "src/resolve/" : "A step of the import") + " may not import this: " + from + " → " + to);
}

// The steps that calculate rows run only on that way. A type of a step is erased, so any module can name it.
const rowSteps = /^dist\/import\/(?:assemble(?:-belts|-build|-output-lines)?|flows(?:-lanes|-solve)?|geometry)(?:\.js)?$/;
function checkRowSteps(from, to) {
    if (rowSteps.test(to) && !/^dist\/(?:import|resolve)\//.test(from)) throw Error("Only src/resolve/ may run a step that calculates rows: " + from + " → " + to);
}

// Each file is parsed once, for the area check, the package walk and the export check.
const parsed = new Map();
function parse(file) {
    if (!parsed.has(file)) parsed.set(file, ts.createSourceFile(file, ts.sys.readFile(file), ts.ScriptTarget.Latest, true));
    return parsed.get(file);
}

// Every file of src/crafting/ lies in the folder of its area. engine-areas.json names the files that may lie directly in
// src/crafting/, each with its reason, and by area the modules that only the area itself imports, without .ts.
function checkAreas() {
    const { "loose files": loose, "private modules": privateOf } = require("./engine-areas.json");
    const crafting = path.join(root, "src/crafting");
    const report = message => {
        console.error(message);
        process.exitCode = 1;
    };
    const outdated = message => report("scripts/engine-areas.json is out of date: " + message);

    const entries = fs.existsSync(crafting) ? fs.readdirSync(crafting, { withFileTypes: true }) : [];
    // Hidden files come from the system or an editor.
    const found = entries.filter(entry => entry.isFile() && !entry.name.startsWith(".")).map(entry => entry.name);
    for (const name of found) {
        if (!Object.hasOwn(loose, name)) {
            report("src/crafting/" + name + " lies in no area. Move it into the folder of the area that it belongs to, src/crafting/<area>/. CONTRIBUTING.md names the areas.");
        }
    }
    for (const name of Object.keys(loose)) if (!found.includes(name)) outdated(name + " is not in src/crafting/");
    const privateModules = new Map();
    for (const [area, names] of Object.entries(privateOf)) {
        for (const name of names) {
            if (!fs.existsSync(path.join(crafting, area, name + ".ts"))) outdated(name + ".ts is not in src/crafting/" + area + "/");
            privateModules.set(area + "/" + name, { area, name });
        }
    }

    // Where a module is in crafting/, without its extension. Scripts leave out src/ and dist/.
    const placeOf = file => /^(?:(?:\.\.\/)*(?:src|dist)\/)?crafting\/(.+?)(?:\.[cm]?[jt]sx?)?$/.exec(path.posix.normalize(file))?.[1];
    // Read every literal path, since preProcessFile misses some forms (`export * as`, and all that follows some regular expressions).
    const sources = fileNames.filter(file => !/\.test\.tsx?$/.test(file));
    const scripts = ts.sys.readDirectory(path.join(root, "scripts"), [".js", ".mjs", ".cjs", ".ts"]);
    const names = [...privateModules.values()].map(({ name }) => name);
    for (const file of [...sources, ...scripts]) {
        // Few files name a private module, and walking all of them would slow the build.
        const text = fs.readFileSync(file, "utf8");
        if (!names.some(name => text.includes(name))) continue;
        const source = parse(file);
        const place = placeOf(relative(file));
        ts.forEachChild(source, function visit(node) {
            if (ts.isStringLiteralLike(node) && /^(?:\.|crafting\/)/.test(node.text)) {
                const target = node.text.startsWith(".") ? relative(path.resolve(path.dirname(file), node.text)) : node.text;
                const found = privateModules.get(placeOf(target));
                if (found && !place?.startsWith(found.area + "/")) {
                    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
                    report(relative(file) + ":" + line + " Only src/crafting/" + found.area + "/ may import its private module " + found.name);
                }
            }
            ts.forEachChild(node, visit);
        });
    }
}
if (path.dirname(project) === root) checkAreas();

// Resolve aliases and type-only imports before TypeScript erases them. Check intermediaries too.
const cache = ts.createModuleResolutionCache(path.dirname(project), file => ts.sys.useCaseSensitiveFileNames ? file : file.toLowerCase(), options);
const resolveImport = (specifier, file) => ts.resolveModuleName(specifier, file, options, ts.sys, cache).resolvedModule;
const files = fileNames.filter(file => !/(?:\.d\.ts$|\.test\.tsx?$|\/src\/test\/)/.test(file));
for (const file of files) {
    for (const specifier of imports(file)) {
        const target = resolveImport(specifier, file);
        const to = target ? relative(target.resolvedFileName) : specifier;
        check(relative(file), to);
        if (path.dirname(project) === root) {
            checkRecords(relative(file), to);
            checkResolve(relative(file), to);
        }
    }
}

if (path.dirname(project) === root) {
    // Scripts also load compiled modules through the dist helper in scripts/lib.js.
    for (const file of ts.sys.readDirectory(path.join(root, "scripts"), [".js", ".mjs", ".cjs", ".ts"])) {
        for (const specifier of imports(file)) check(relative(file), specifier.startsWith(".") ? relative(path.resolve(path.dirname(file), specifier)) : specifier);
        for (const [, specifier] of fs.readFileSync(file, "utf8").matchAll(/\bdist\(\s*["']([^"']+)["']/g)) check(relative(file), specifier);
    }

    // Follow emitted requires, including dynamic imports, without counting stale output or type cycles.
    const outputs = new Set(files.map(file => path.join(options.outDir, path.relative(options.rootDir, file).replace(/\.ts$/, ".js"))));
    const reachesNode = new Map();
    const stack = new Set();
    function visit(file) {
        if (stack.has(file)) throw Error("Engine import cycle: " + [...stack, file].map(relative).join(" → "));
        if (reachesNode.has(file)) return reachesNode.get(file);
        let host = nodeHost.test(relative(file)) ? relative(file) : null;
        stack.add(file);
        for (const specifier of imports(file)) {
            if (!specifier.startsWith(".")) continue;
            const base = path.resolve(path.dirname(file), specifier);
            check(relative(file), relative(base));
            checkAssessment(relative(file), relative(base));
            checkRowSteps(relative(file), relative(base));
            if (base.endsWith(".json") && fs.existsSync(base)) continue;
            const target = [base, base + ".js", path.join(base, "index.js")].find(candidate => outputs.has(candidate));
            if (!target) throw Error("Cannot resolve " + specifier + " from " + relative(file));
            const via = visit(target);
            if (via && !host) host = relative(file) + " → " + via;
        }
        stack.delete(file);
        reachesNode.set(file, host);
        return host;
    }
    for (const file of outputs) visit(file);

    // Browser and worker entries never load the Node host, directly or through another module.
    const declared = require("../package.json").exports;
    for (const entry of browserEntries) {
        const { types, import: esm, require: cjs } = declared["./" + entry];
        if (types !== "./dist/" + entry + "/index.d.ts" || [esm, cjs].some(file => file !== "./dist/" + entry + "/index.js")) throw Error("The " + entry + " export must name dist/" + entry + "/index");
    }
    for (const entry of browserEntries) {
        const start = path.join(options.outDir, entry, "index.js");
        if (!outputs.has(start)) throw Error("Cannot resolve the " + entry + " entry");
        const route = reachesNode.get(start);
        if (route) throw Error("The " + entry + " entry reaches the Node host: " + route);
    }
}

// A package linted through its own tsconfig keeps every module path inside its folder:
// source, tests, scripts and config, in every import form a bundler or Node follows.
const base = path.dirname(project);
if (base !== root) {
    const realBase = fs.realpathSync(base);
    // Follow the deepest existing folder through links, so node_modules/clock-generator is outside.
    function real(target) {
        const tail = [];
        while (!fs.existsSync(target) && path.dirname(target) !== target) {
            tail.unshift(path.basename(target));
            target = path.dirname(target);
        }
        return path.join(fs.realpathSync(target), ...tail);
    }
    function leaves(target) {
        const rel = path.relative(realBase, real(target));
        return path.isAbsolute(rel) || rel.split(path.sep)[0] === "..";
    }
    // Check the mapping itself, including aliases used only by globs or tests.
    const pathsBase = options.baseUrl ?? options.pathsBasePath ?? base;
    for (const [alias, targets] of Object.entries(options.paths ?? {})) {
        for (const target of targets) {
            if (!leaves(path.resolve(pathsBase, target))) continue;
            console.error(path.basename(project) + " Alias leaves the package: " + alias + " → " + target);
            process.exitCode = 1;
        }
    }
    // Without an alias, TypeScript looks for a plain name below baseUrl.
    if (options.baseUrl && leaves(options.baseUrl)) {
        console.error(path.basename(project) + " baseUrl leaves the package: " + path.relative(base, options.baseUrl).split(path.sep).join("/")
            + " (name a folder of the package, or remove it)");
        process.exitCode = 1;
    }
    const wildcard = segment => ["*", "?", "[", "{"].some(mark => segment.includes(mark));
    // Where an alias or baseUrl sends a plain name, also when TypeScript finds no module there: an asset or a pattern.
    function mapped(name) {
        const aliases = Object.entries(options.paths ?? {}).map(([alias, targets]) => ({ parts: alias.split("*"), targets }));
        const fits = ({ parts: [head, tail] }) => tail === undefined ? name === head
            : name.length >= head.length + tail.length && name.startsWith(head) && name.endsWith(tail);
        // TypeScript takes the exact name, then the longest text before the star.
        const rank = ({ parts: [head, tail] }) => tail === undefined ? Infinity : head.length;
        const [found] = aliases.filter(fits).sort((a, b) => rank(b) - rank(a));
        const star = found?.parts.length > 1 ? name.slice(found.parts[0].length, name.length - found.parts[1].length) : "";
        const targets = (found?.targets ?? []).map(target => path.resolve(pathsBase, target.replace("*", () => star)));
        const plain = options.baseUrl && path.resolve(options.baseUrl, name);
        return plain && fs.existsSync(plain) ? [...targets, plain] : targets;
    }
    // Whether the rest of a glob passes through a folder below this one that is a link out of the package.
    function passesLink(folder, [segment, ...rest], exhaustive, seen = new Set()) {
        // A brace that spans folders is read as any path below.
        if (segment.includes("{") && (segment.includes("**") || segment.split("{").length !== segment.split("}").length)) [segment, rest] = ["**", []];
        const deep = segment === "**";
        // The last part names files.
        if (!deep && rest.length === 0 || !fs.existsSync(folder)) return false;
        const state = rest.length + " " + fs.realpathSync(folder);
        if (seen.has(state)) return false;
        seen.add(state);
        if (deep && rest.length > 0 && passesLink(folder, rest, exhaustive, seen)) return true;
        return fs.readdirSync(folder).some(name => {
            // Vite leaves this folder out of every glob that is not exhaustive.
            if (name === "node_modules" && !exhaustive) return false;
            // Vite reads parentheses as plain characters.
            if (!deep && !path.matchesGlob(name, segment.replace(/[()]/g, "\\$&"))) return false;
            const target = path.join(folder, name);
            if (!fs.statSync(target, { throwIfNoEntry: false })?.isDirectory()) return false;
            return leaves(target) || passesLink(target, deep ? [segment, ...rest] : rest, exhaustive, seen);
        });
    }
    // `absolute` is where "/x" points: the package root for Vite, the file system for Node and URLs.
    // `glob` is set for a pattern of import.meta.glob: the folder it starts from, and whether it is exhaustive. A pattern
    // that excludes files loads nothing through a link.
    function resolvePackage(file, specifier, pattern = false, absolute = false, glob = undefined, excludes = false) {
        const segments = specifier.split("/");
        const first = pattern ? segments.findIndex(wildcard) : -1;
        if (first >= 0 && segments.slice(first).includes("..")) return { escaped: true };
        let text = first >= 0 ? segments.slice(0, first).join("/") : specifier;
        if (!pattern) text = text.split(/[?#]/, 1)[0];
        const relativePath = /^\.\.?(?:\/|$)/.test(text);
        const rooted = text.startsWith("/");
        if (rooted && !absolute) text = path.join(base, text);
        if (relativePath || rooted || (text === "" && pattern)) {
            const folder = glob && specifier.startsWith("**") ? base : path.resolve(glob?.folder ?? path.dirname(file), text);
            if (leaves(folder) || glob && !excludes && first >= 0 && passesLink(folder, segments.slice(first), glob.exhaustive)) return { escaped: true };
        } else if (segments.includes("..")) {
            // Reject traversal supplied by the caller even when the alias root is local.
            return { escaped: true };
        } else if (glob || !pattern) {
            for (const target of mapped(glob ? specifier : text)) {
                const parts = path.relative(base, target).split(path.sep);
                const start = glob ? parts.findIndex(wildcard) : -1;
                const folder = path.resolve(base, ...(start >= 0 ? parts.slice(0, start) : parts));
                if (leaves(folder) || !excludes && start >= 0 && passesLink(folder, parts.slice(start), glob.exhaustive)) return { escaped: true };
            }
        }
        if (pattern || !text) return { escaped: false };
        // Follow TS resolution for extensionless relative paths and local aliases, without rejecting external packages.
        const target = resolveImport(text, file);
        const escaped = Boolean(target && (relativePath || !target.isExternalLibraryImport) && leaves(target.resolvedFileName));
        return { escaped, target };
    }
    function literal(node) {
        node = ts.skipOuterExpressions(node);
        if (ts.isStringLiteralLike(node)) return { value: node.text, pattern: false };
        // A template keeps its literal head; the rest is unknown, so read it as a wildcard.
        if (ts.isTemplateExpression(node)) return { value: node.head.text + "*", pattern: true };
        return null;
    }
    const isImportMeta = node => ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword;
    const isImport = node => ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
    const mocks = new Set(["mock", "doMock", "unmock", "doUnmock", "importActual", "importMock"]);

    function checkPackage(source, product) {
        const file = source.fileName;
        // Nothing here can follow a computed path. Product code spells every path out; scripts and tests may compute one.
        function reportComputed(node, specifier) {
            if (!product) return;
            report(source, node, "Module path is computed: " + specifier.getText(source).replace(/\s+/g, " ") + ". Write it out as a string, so that this check can follow it.");
        }
        function check(node, specifier, { glob, absolute = false } = {}) {
            if (!specifier) return;
            const found = literal(specifier);
            if (!found) return reportComputed(node, specifier);
            const pattern = Boolean(glob) || found.pattern;
            const value = glob && found.value.startsWith("!") ? found.value.slice(1) : found.value;
            const { escaped, target } = resolvePackage(file, value, pattern, absolute, glob, value !== found.value);
            if (escaped) return reportEscape(source, node, found.value);
            if (!product) return;
            const name = value.split(/[?#]/, 1)[0];
            if (name.startsWith("node:") || isBuiltin(name)
                || (/^clock-generator(?:$|\/)/.test(name) && !browserEntries.some(entry => name === "clock-generator/" + entry))) {
                return report(source, node, "Product UI cannot import: " + found.value + ".");
            }
            if (found.pattern) return reportComputed(node, specifier);
            if (target && pending.has(target.resolvedFileName)) productFiles.add(target.resolvedFileName);
        }
        function checkGlob(node, [patterns, settings]) {
            if (!patterns) return;
            const glob = { folder: path.dirname(file), exhaustive: false };
            const object = settings && ts.skipOuterExpressions(settings);
            if (object && !ts.isObjectLiteralExpression(object)) reportComputed(node, object);
            for (const property of object?.properties ?? []) {
                if (!property.name || ts.isComputedPropertyName(property.name)) {
                    reportComputed(node, property);
                    continue;
                }
                const name = property.name.text;
                if (name === "exhaustive") glob.exhaustive = true;
                if (name !== "base") continue;
                const folder = property.initializer && literal(property.initializer);
                if (!folder || folder.pattern) {
                    reportComputed(node, property.initializer ?? property.name);
                    continue;
                }
                glob.folder = folder.value.startsWith("/") ? path.join(base, folder.value) : path.resolve(glob.folder, folder.value);
                if (leaves(glob.folder)) return reportEscape(source, node, folder.value);
            }
            const list = ts.skipOuterExpressions(patterns);
            for (const item of ts.isArrayLiteralExpression(list) ? list.elements : [list]) check(node, item, { glob });
        }
        function visit(node) {
            if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isJSDocImportTag?.(node)) && node.moduleSpecifier) {
                check(node, node.moduleSpecifier);
            } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
                check(node, node.moduleReference.expression, { absolute: true });
            } else if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
                check(node, node.name);
            } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
                check(node, node.argument.literal);
            } else if (ts.isCallExpression(node)) {
                const callee = node.expression;
                const [first] = node.arguments;
                if (isImport(node)) check(node, first);
                else if (ts.isIdentifier(callee) && callee.text === "require") check(node, first, { absolute: true });
                else if (ts.isPropertyAccessExpression(callee)) {
                    const owner = ts.skipOuterExpressions(callee.expression);
                    const name = callee.name.text;
                    if (ts.isIdentifier(owner) && owner.text === "require" && name === "resolve") check(node, first, { absolute: true });
                    else if (ts.isIdentifier(owner) && (owner.text === "vi" || owner.text === "vitest") && mocks.has(name)) {
                        // vi.mock(import("./x")) holds an import, which is checked by itself.
                        if (first && !isImport(first)) check(node, first);
                    }
                    else if (isImportMeta(owner) && name === "resolve") check(node, first);
                    else if (isImportMeta(owner) && (name === "glob" || name === "globEager")) checkGlob(node, node.arguments);
                }
            } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL") {
                // Vite and Node read new URL("<path>", import.meta.url) as a file next to this module.
                const [first, second] = node.arguments ?? [];
                if (second && ts.isPropertyAccessExpression(second) && isImportMeta(second.expression) && second.name.text === "url") {
                    check(node, first, { absolute: true });
                }
            }
            for (const doc of node.jsDoc ?? []) visit(doc);
            ts.forEachChild(node, visit);
        }
        for (const reference of source.referencedFiles) {
            if (resolvePackage(file, reference.fileName).escaped) reportEscape(source, reference.pos, reference.fileName);
        }
        visit(source);
    }
    function reportEscape(source, at, specifier) {
        report(source, at, "Module path leaves the package: " + specifier + ". Keep the file inside or import a published entry.");
    }
    function report(source, at, message) {
        const position = typeof at === "number" ? at : at.getStart(source);
        const line = source.getLineAndCharacterOfPosition(position).line + 1;
        const name = path.relative(base, source.fileName).split(path.sep).join("/");
        console.error(name + ":" + line + " " + message);
        process.exitCode = 1;
    }

    const kinds = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
    const pending = new Set(ts.sys.readDirectory(base, kinds, ["node_modules", "dist", "dist-page"]));
    const productFiles = new Set([...pending].filter(file => {
        const name = path.relative(base, file).split(path.sep).join("/");
        return name.startsWith("src/") && !/(?:\.d\.ts$|\.(?:test|spec)\.[^.]+$|\/(?:test|tests|__tests__)\/)/.test(name);
    }));
    // Set iteration includes newly discovered helpers, even outside src. Visit each file once.
    for (const file of productFiles) {
        pending.delete(file);
        checkPackage(parse(file), true);
    }
    for (const file of pending) checkPackage(parse(file), false);
}

// Public entry points collect names. Everywhere else a caller should be able to go straight to the definition.
function checkExports(file) {
    const source = parse(file);
    const imports = new Set();
    // Default bindings from .json modules; only a genuine typed view may export them.
    const jsonImports = new Set();
    // Members of these names are another module's definitions.
    const namespaces = new Set();
    const lines = new Set();
    const exported = node => node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword);
    for (const node of source.statements) {
        if (ts.isImportEqualsDeclaration(node)) {
            if (exported(node)) report(node);
            imports.add(node.name.text);
            namespaces.add(node.name.text);
        }
        if (!ts.isImportDeclaration(node) || !node.importClause) continue;
        const { name, namedBindings, isTypeOnly } = node.importClause;
        if (name) {
            imports.add(name.text);
            if (!isTypeOnly && ts.isStringLiteralLike(node.moduleSpecifier) && node.moduleSpecifier.text.endsWith(".json")) {
                jsonImports.add(name.text);
            }
        }
        if (namedBindings && ts.isNamespaceImport(namedBindings)) {
            imports.add(namedBindings.name.text);
            namespaces.add(namedBindings.name.text);
        } else for (const item of namedBindings?.elements ?? []) imports.add(item.name.text);
    }
    // A bare import or a namespace member forwards it. Casts do not change runtime identity.
    function forwards(expression, member) {
        expression = ts.skipOuterExpressions(expression);
        if (ts.isIdentifier(expression)) return (member ? namespaces : imports).has(expression.text);
        return ts.isPropertyAccessExpression(expression) && forwards(expression.expression, true);
    }
    // Accept an explicit fixture shape rather than trying to evaluate arbitrary TypeScript aliases.
    function isViewType(type) {
        if (ts.isParenthesizedTypeNode(type)) return isViewType(type.type);
        if (ts.isArrayTypeNode(type)) return isViewType(type.elementType);
        if (ts.isTypeLiteralNode(type)) return type.members.length > 0;
        if (!ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return false;
        const name = type.typeName.text;
        if (name === "Record" && type.typeArguments?.length === 2) return isViewType(type.typeArguments[1]);
        return source.statements.some(node => ts.isInterfaceDeclaration(node) && node.name.text === name && node.members.length > 0);
    }
    // A typed view of an imported JSON fixture owns its schema. It forwards no code.
    function isTypedJsonView(declaration) {
        const { name, type, initializer } = declaration;
        if (!ts.isIdentifier(name) || !initializer) return false;
        const target = ts.skipOuterExpressions(initializer);
        if (!ts.isIdentifier(target) || !jsonImports.has(target.text)) return false;
        if (type) return isViewType(type);
        let expression = initializer;
        while (expression && (ts.isParenthesizedExpression(expression) || ts.isNonNullExpression(expression))) {
            expression = expression.expression;
        }
        return Boolean(expression
            && (ts.isAsExpression(expression) || ts.isTypeAssertionExpression(expression))
            && isViewType(expression.type));
    }
    // A const that only renames an import forwards it, exported directly or later.
    for (const node of source.statements) {
        if (!ts.isVariableStatement(node) || !(node.declarationList.flags & ts.NodeFlags.Const)) continue;
        for (const declaration of node.declarationList.declarations) {
            const { name, initializer } = declaration;
            if (!initializer || !forwards(initializer, !ts.isIdentifier(name))) continue;
            if (isTypedJsonView(declaration)) continue;
            if (exported(node)) report(node);
            else if (ts.isIdentifier(name)) {
                imports.add(name.text);
                if (forwards(initializer, true)) namespaces.add(name.text);
            } else for (const item of name.elements) if (item.name && ts.isIdentifier(item.name)) imports.add(item.name.text);
        }
    }
    for (const node of source.statements) {
        if (ts.isExportDeclaration(node)) {
            if (node.moduleSpecifier) report(node);
            else if (node.exportClause.elements.some(item => imports.has((item.propertyName ?? item.name).text))) report(node);
        } else if (ts.isExportAssignment(node)) {
            if (forwards(node.expression, false)) report(node);
        }
    }
    for (const line of [...lines].sort((a, b) => a - b)) {
        console.error(relative(file) + ":" + line + " Re-export only at a context index.ts. Import the definition at the caller.");
        process.exitCode = 1;
    }
    function report(node) {
        lines.add(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
    }
}

for (const area of ["src", "tests"]) {
    const directory = path.resolve(path.dirname(project), area);
    for (const file of ts.sys.readDirectory(directory, [".ts", ".tsx"], ["**/.scratch/**"])) {
        if (file.endsWith(".d.ts")) continue;
        const entry = area === "src" && path.basename(file) === "index.ts"
            && (path.dirname(project) === root || /^features[/\\](?:[^/\\]+|configuration[/\\]editor)[/\\]index\.ts$/.test(path.relative(directory, file)));
        if (!entry) checkExports(file);
    }
}
