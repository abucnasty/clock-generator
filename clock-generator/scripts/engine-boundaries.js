const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const project = path.resolve(process.argv[2] ?? "tsconfig.json");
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

// Resolve aliases and type-only imports before TypeScript erases them. Check intermediaries too.
const files = fileNames.filter(file => !/(?:\.d\.ts$|\.test\.tsx?$|\/src\/test\/)/.test(file));
for (const file of files) {
    for (const specifier of imports(file)) {
        const target = ts.resolveModuleName(specifier, file, options, ts.sys).resolvedModule;
        check(relative(file), target ? relative(target.resolvedFileName) : specifier);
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
    for (const entry of ["browser", "light", "worker-engine", "search-route"]) {
        const start = path.join(options.outDir, entry, "index.js");
        if (!outputs.has(start)) throw Error("Cannot resolve the " + entry + " entry");
        const route = reachesNode.get(start);
        if (route) throw Error("The " + entry + " entry reaches the Node host: " + route);
    }
}

// Public entry points collect names. Everywhere else a caller should be able to go straight to the definition.
function checkExports(file) {
    const source = ts.createSourceFile(file, ts.sys.readFile(file), ts.ScriptTarget.Latest);
    const imports = new Set();
    for (const node of source.statements) {
        if (ts.isImportEqualsDeclaration(node)) {
            if (node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) report(node);
            imports.add(node.name.text);
        }
        if (!ts.isImportDeclaration(node) || !node.importClause) continue;
        const { name, namedBindings } = node.importClause;
        if (name) imports.add(name.text);
        if (namedBindings && ts.isNamespaceImport(namedBindings)) imports.add(namedBindings.name.text);
        else for (const item of namedBindings?.elements ?? []) imports.add(item.name.text);
    }
    for (const node of source.statements) {
        if (ts.isExportDeclaration(node)) {
            if (node.moduleSpecifier) report(node);
            else if (node.exportClause.elements.some(item => imports.has((item.propertyName ?? item.name).text))) report(node);
        } else if (ts.isExportAssignment(node)) {
            const name = ts.skipOuterExpressions(node.expression);
            if (ts.isIdentifier(name) && imports.has(name.text)) report(node);
        }
    }
    function report(node) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        console.error(relative(file) + ":" + line + " Re-export only at a context index.ts. Import the definition at the caller.");
        process.exitCode = 1;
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
