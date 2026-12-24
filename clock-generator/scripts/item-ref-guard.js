const path = require("node:path");
const ts = require("typescript");

const project = path.resolve(process.argv[2]);
const read = ts.readConfigFile(project, ts.sys.readFile);
if (read.error) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, "\n"));
const config = ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(project));
if (config.errors.length > 0) throw new Error(config.errors.map(error => ts.flattenDiagnosticMessageText(error.messageText, "\n")).join("\n"));
const program = ts.createProgram(config.fileNames, config.options);
const checker = program.getTypeChecker();
const sourceFiles = program.getSourceFiles();
const isItemFile = file => /(?:^|[\\/])item-ref(?:\.d)?\.ts$/.test(file.fileName);
const itemSymbols = new Set(sourceFiles.filter(isItemFile).flatMap(file => file.statements
    .filter(node => ts.isInterfaceDeclaration(node) && (node.name.text === "ItemRef" || node.name.text === "RecipeRef"))
    .map(node => checker.getSymbolAtLocation(node.name))));
if (itemSymbols.size === 0) {
    process.stderr.write("item-ref guard: no ItemRef declaration\n");
    process.exit(1);
}

const files = sourceFiles.filter(file => !file.isDeclarationFile && !program.isSourceFileFromExternalLibrary(file)
    && !/[\\/]src[\\/]test[\\/]|\.test\.[cm]?[tj]sx?$/.test(file.fileName));

const typeOf = node => checker.getTypeAtLocation(node);
const typeArgs = type => type.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(type) : [];
const nameOf = type => type.getSymbol()?.getName();
const arrayOf = type => checker.isArrayType(type) || checker.isTupleType(type);

function held(type) {
    if (!type) return [];
    if (type.isUnionOrIntersection()) return type.types.flatMap(held);
    if (arrayOf(type)) return typeArgs(type).flatMap(held);
    return [type];
}

const isItem = type => held(type).some(type => itemSymbols.has(type.getSymbol()));
const isUnverified = type => (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
const isString = type => (type.flags & ts.TypeFlags.StringLike) !== 0
    || (type.isUnionOrIntersection() && type.types.some(isString));

const containsCache = new Map();

function childrenOf(type) {
    if (type.isUnionOrIntersection()) return type.types;
    if (!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.TypeParameter))) return [];
    const children = [...typeArgs(type), ...(type.aliasTypeArguments ?? [])];
    const declarations = type.getSymbol()?.declarations ?? [];
    // Library declarations can receive ItemRef through type parameters. Their own fields cannot name it.
    if (declarations.length > 0 && declarations.every(declaration => {
        const file = declaration.getSourceFile();
        return program.isSourceFileDefaultLibrary(file)
            || program.isSourceFileFromExternalLibrary(file) && !/[\\/]clock-generator[\\/]dist[\\/]/.test(file.fileName);
    })) return children;
    for (const property of type.getProperties()) {
        const at = property.valueDeclaration ?? property.declarations?.[0];
        if (at) children.push(checker.getTypeOfSymbolAtLocation(property, at));
    }
    for (const info of checker.getIndexInfosOfType(type)) children.push(info.type);
    for (const signature of [...type.getCallSignatures(), ...type.getConstructSignatures()]) {
        children.push(signature.getReturnType());
        for (const parameter of signature.parameters) {
            const at = parameter.valueDeclaration ?? parameter.declarations?.[0];
            if (at) children.push(checker.getTypeOfSymbolAtLocation(parameter, at));
        }
    }
    return children;
}

function containsItem(type) {
    if (!type) return false;
    const pending = [type];
    const parents = new Map([[type, undefined]]);
    for (let cursor = 0; cursor < pending.length; cursor++) {
        const next = pending[cursor];
        const cached = containsCache.get(next);
        if (cached === true || isItem(next)) {
            for (let parent = next; parent !== undefined; parent = parents.get(parent)) containsCache.set(parent, true);
            return true;
        }
        if (cached === false) continue;
        for (const child of childrenOf(next)) {
            if (parents.has(child)) continue;
            parents.set(child, next);
            pending.push(child);
        }
    }
    // Every type visited in this search can reach only other visited types.
    for (const next of pending) containsCache.set(next, false);
    return false;
}

const collectionNames = new Set(["Set", "Map", "WeakSet", "WeakMap", "ReadonlySet", "ReadonlyMap"]);
function collectionKeys(type, seen = new Set()) {
    if (!type || seen.has(type)) return [];
    seen.add(type);
    if (type.isUnionOrIntersection()) return type.types.flatMap(part => collectionKeys(part, seen));
    if (collectionNames.has(nameOf(type))) return typeArgs(type).slice(0, 1);
    return (type.getBaseTypes?.() ?? []).flatMap(base => collectionKeys(base, seen));
}

const nullish = node => node.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(node) && node.text === "undefined");
const equality = new Set([ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken]);
const search = new Set(["includes", "indexOf", "lastIndexOf"]);

function itemOperands(node) {
    if (ts.isBinaryExpression(node)) {
        const { left, right, operatorToken } = node;
        if (equality.has(operatorToken.kind) && !nullish(left) && !nullish(right)) return ["identity", [typeOf(left), typeOf(right)]];
        if (operatorToken.kind === ts.SyntaxKind.PlusToken && (isString(typeOf(left)) || isString(typeOf(right)))) {
            return ["text", [typeOf(left), typeOf(right)]];
        }
    }
    if (ts.isSwitchStatement(node) || ts.isCaseClause(node)) return ["identity", [typeOf(node.expression)]];
    if (ts.isTemplateSpan(node)) return ["text", [typeOf(node.expression)]];
    if (ts.isTypeOfExpression(node)) return ["typeof", [typeOf(node.expression)]];
    if (ts.isNewExpression(node)) {
        return ["collection", [...collectionKeys(typeOf(node)), ...collectionKeys(checker.getContextualType(node))]];
    }
    if (ts.isTypeReferenceNode(node) || (ts.isExpressionWithTypeArguments(node) && ts.isHeritageClause(node.parent))) {
        return ["collection", collectionKeys(typeOf(node))];
    }
    if (!ts.isCallExpression(node)) return undefined;
    const call = node.expression;
    if (ts.isIdentifier(call) && call.text === "String") return ["text", node.arguments.map(typeOf)];
    if (!ts.isPropertyAccessExpression(call)) return undefined;
    const method = call.name.text;
    const receiver = typeOf(call.expression);
    const array = receiver.isUnionOrIntersection() ? receiver.types.some(arrayOf) : arrayOf(receiver);
    if (search.has(method)) return ["search", [...(array ? [receiver] : []), ...node.arguments.map(typeOf)]];
    if (method === "toString" || (array && (method === "join" || ["sort", "toSorted"].includes(method) && node.arguments.length === 0))) {
        return ["text", [receiver]];
    }
    if (array && method === "map" && node.arguments.some(arg => arg.getText() === "String" || arg.getText() === "JSON.stringify")) {
        return ["text", [receiver]];
    }
    return undefined;
}

function functionOrClass(node) {
    return ts.isFunctionLike(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node);
}

const owners = new Map();
const generic = [];
const checks = [];
function collect(node, ancestors = []) {
    const own = functionOrClass(node) && node.typeParameters?.length > 0 ? {
        declaration: node, parameters: node.typeParameters.map(typeOf), compared: new Set(),
    } : undefined;
    if (own) {
        owners.set(node, own);
        ancestors = [...ancestors, own];
    }
    const check = itemOperands(node);
    if (check) checks.push({ node, rule: check[0], operands: check[1], ancestors });
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) generic.push({ node, ancestors });
    ts.forEachChild(node, child => collect(child, ancestors));
}
for (const file of files) collect(file);

function mark(ancestors, operands) {
    let changed = false;
    const types = new Set(operands.flatMap(held));
    for (const owner of ancestors) {
        owner.parameters.forEach((parameter, index) => {
            if (!types.has(parameter) || owner.compared.has(index)) return;
            const constraint = checker.getBaseConstraintOfType(parameter);
            if (constraint && held(constraint).every(part => (part.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike)) !== 0)) return;
            owner.compared.add(index);
            changed = true;
        });
    }
    return changed;
}

function declarationOf(node) {
    const declaration = checker.getResolvedSignature(node)?.getDeclaration();
    if (declaration && ts.isConstructorDeclaration(declaration)) return declaration.parent;
    if (declaration && owners.has(declaration)) return declaration;
    const type = typeOf(node.expression);
    return type.getSymbol()?.declarations?.find(declaration => owners.has(declaration))
        ?? type.getConstructSignatures()[0]?.declaration?.parent;
}

function comparedAt(node) {
    const declaration = declarationOf(node);
    const owner = owners.get(declaration);
    if (!owner || owner.compared.size === 0) return [];
    const operands = [];
    const formals = checker.getResolvedSignature(node)?.getDeclaration()?.parameters ?? [];
    for (const index of owner.compared) {
        const supplied = node.typeArguments?.[index];
        if (supplied) operands.push(checker.getTypeFromTypeNode(supplied));
        else if (ts.isNewExpression(node)) {
            const inferred = typeArgs(typeOf(node))[index];
            if (inferred) operands.push(inferred);
        }
        formals.forEach((formal, position) => {
            if (held(typeOf(formal)).includes(owner.parameters[index]) && node.arguments?.[position]) {
                operands.push(typeOf(node.arguments[position]));
            }
        });
    }
    return operands;
}

for (const { rule, ancestors, operands } of checks) {
    if (rule !== "typeof") mark(ancestors, operands);
}
for (let changed = true; changed;) {
    changed = false;
    for (const { node, ancestors } of generic) if (mark(ancestors, comparedAt(node))) changed = true;
}

const findings = new Map();
function report(node, rule) {
    const file = node.getSourceFile();
    const { line, character } = file.getLineAndCharacterOfPosition(node.getStart());
    const key = `${file.fileName}:${line + 1}:${character + 1} ${rule}`;
    findings.set(key, { key, file: file.fileName, line, character });
}
for (const { node, rule, operands } of checks) {
    if (operands.some(isItem)) report(node, rule);
}
for (const { node } of generic) {
    if (comparedAt(node).some(isItem)) report(node, "generic");
}

function checkBoundary(node) {
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
        if (isUnverified(typeOf(node.expression)) && containsItem(checker.getTypeFromTypeNode(node.type))) report(node, "cast");
    }
    if (ts.isExpressionNode(node)) {
        const type = typeOf(node);
        if ((type.flags & ts.TypeFlags.Any) !== 0 && containsItem(checker.getContextualType(node))) report(node, "any");
    }
    if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
        const parent = node.parent;
        const access = ts.isPropertyAccessExpression(parent) ? parent : node;
        const usedBy = access.parent;
        const isCallTarget = (ts.isCallExpression(usedBy) || ts.isNewExpression(usedBy)) && usedBy.expression === access;
        const isAssigned = ts.isBinaryExpression(usedBy) && usedBy.operatorToken.kind === ts.SyntaxKind.EqualsToken && usedBy.left === access;
        if (!isCallTarget && !isAssigned && !ts.isExportAssignment(parent) && ts.isExpressionNode(node) && !ts.isDeclarationName(node)) {
            const signatures = [...typeOf(node).getCallSignatures(), ...typeOf(node).getConstructSignatures()];
            if (signatures.some(signature => owners.get(signature.declaration)?.compared.size > 0)) report(node, "generic");
        }
    }
    ts.forEachChild(node, checkBoundary);
}
for (const file of files) if (!isItemFile(file)) checkBoundary(file);

for (const { key } of [...findings.values()].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.character - b.character)) {
    process.stdout.write(key + "\n");
}
if (findings.size > 0) process.exitCode = 1;
