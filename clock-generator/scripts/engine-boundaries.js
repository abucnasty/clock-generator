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
        const { name, namedBindings } = node.importClause;
        // A typed view of an imported JSON fixture owns its schema. It forwards no code.
        if (name && !node.moduleSpecifier.text.endsWith(".json")) imports.add(name.text);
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
    // A const that only renames an import forwards it, exported directly or later.
    for (const node of source.statements) {
        if (!ts.isVariableStatement(node) || !(node.declarationList.flags & ts.NodeFlags.Const)) continue;
        for (const { name, initializer } of node.declarationList.declarations) {
            if (!initializer || !forwards(initializer, !ts.isIdentifier(name))) continue;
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
