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
const imports = file => ts.preProcessFile(fs.readFileSync(file, "utf8"), true, true).importedFiles.map(item => item.fileName);

function check(from, to) {
    if (/^(?:src|dist)\//.test(from) && /(^|\/)clock-generator-ui\//.test(to)) {
        throw Error("Engine depends on UI: " + from + " → " + to);
    }
    const owner = /^(?:src|dist)\/crafting\/search\/(?!node-|native-route)/.test(from);
    if (!owner && privateSearch.test(to)) throw Error("Use the Search entry: " + from + " → " + to);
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
    for (const file of ts.sys.readDirectory(path.join(root, "scripts"), [".js", ".mjs", ".cjs"])) {
        for (const specifier of imports(file)) check(relative(file), specifier);
        for (const [, specifier] of fs.readFileSync(file, "utf8").matchAll(/\bdist\(\s*["']([^"']+)["']/g)) check(relative(file), specifier);
    }

    // Follow emitted requires, including dynamic imports, without counting stale output or type cycles.
    const outputs = new Set(files.map(file => path.join(options.outDir, path.relative(options.rootDir, file).replace(/\.ts$/, ".js"))));
    const visited = new Set();
    const stack = new Set();
    function visit(file) {
        if (stack.has(file)) throw Error("Engine import cycle: " + [...stack, file].map(relative).join(" → "));
        if (visited.has(file)) return;
        visited.add(file);
        stack.add(file);
        for (const specifier of imports(file)) {
            if (!specifier.startsWith(".")) continue;
            const base = path.resolve(path.dirname(file), specifier);
            check(relative(file), relative(base));
            if (base.endsWith(".json") && fs.existsSync(base)) continue;
            const target = [base, base + ".js", path.join(base, "index.js")].find(candidate => outputs.has(candidate));
            if (!target) throw Error("Cannot resolve " + specifier + " from " + relative(file));
            visit(target);
        }
        stack.delete(file);
    }
    for (const file of outputs) visit(file);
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
        } else if (ts.isExportAssignment(node) && ts.isIdentifier(ts.skipOuterExpressions(node.expression)) && imports.has(ts.skipOuterExpressions(node.expression).text)) {
            report(node);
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
            && (path.dirname(project) === root || /^features[/\\][^/\\]+[/\\]index\.ts$/.test(path.relative(directory, file)));
        if (!entry) checkExports(file);
    }
}
