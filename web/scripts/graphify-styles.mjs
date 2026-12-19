import { readFileSync, readdirSync, renameSync, rmSync, statSync, watch, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import selectorParser from 'postcss-selector-parser';
import ts from 'typescript';

const root = fileURLToPath(new URL('../..', import.meta.url));
const sourceDir = join(root, 'web', 'src');
const stylesheet = 'web/src/app/styles.css';
const out = join(root, 'graphify-out');
const basePath = join(out, 'graph.json');
const manifestPath = join(out, 'manifest.json');
const outputPath = join(out, 'graph-with-styles.json');
const dataName = /^data-[\w-]+$/;
const variableName = /^--[\w-]+$/;
const sourceFilePattern = /\.tsx?$/;
const dataToken = (name, value) => value === undefined ? `[${name}]` : `[${name}=${JSON.stringify(value)}]`;
const projectPath = (filename) => relative(root, filename).replaceAll('\\', '/');
const readJson = (filename) => JSON.parse(readFileSync(filename, 'utf8'));

function selectorTokens(selector) {
  const tokens = new Set();
  selectorParser((parsed) => {
    parsed.walkClasses((node) => { tokens.add(`.${node.value}`); });
    parsed.walkAttributes((node) => {
      if (!dataName.test(node.attribute)) return;
      const exact = node.operator === '=' && !node.insensitive;
      tokens.add(dataToken(node.attribute, exact ? node.value : undefined));
    });
  }).processSync(selector);
  return tokens;
}

function cssVariables(value) {
  const tokens = new Set();
  // Skip comments and quoted strings, where var(...) is literal text.
  const references = /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\bvar\(\s*(--[\w-]+)/g;
  for (const match of value.matchAll(references)) {
    if (match[1]) tokens.add(match[1]);
  }
  return tokens;
}

function stylesheetRules() {
  const rules = [];
  const ast = postcss.parse(readFileSync(resolve(root, stylesheet), 'utf8'), { from: stylesheet });
  ast.walkRules((rule) => {
    const tokens = selectorTokens(rule.selector);
    const parents = [];
    for (let parent = rule.parent; parent; parent = parent.parent) {
      if (parent.type !== 'rule') continue;
      parents.unshift(parent.selector);
      for (const token of selectorTokens(parent.selector)) tokens.add(token);
    }
    rule.each((node) => {
      if (node.type !== 'decl') return;
      if (variableName.test(node.prop)) tokens.add(node.prop);
      for (const token of cssVariables(node.value)) tokens.add(token);
    });
    const label = parents.length
      ? `${parents.join(' { ')} { ${rule.selector} ${'}'.repeat(parents.length)}`
      : rule.selector;
    if (tokens.size) rules.push({ label, line: rule.source.start.line, tokens });
  });
  return rules;
}

function unwrap(node) {
  while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)
      || ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node) || ts.isJsxExpression(node))) {
    node = node.expression;
  }
  return node;
}

function stringLiteral(node) {
  node = unwrap(node);
  return node && ts.isStringLiteralLike(node) ? node.text : undefined;
}

function separatedBy(node, leading, otherwise) {
  node = unwrap(node);
  if (!node) return false;
  const value = stringLiteral(node);
  if (value !== undefined) return value ? (leading ? /^\s/ : /\s$/).test(value) : otherwise;
  if (ts.isConditionalExpression(node)) {
    return separatedBy(node.whenTrue, leading, otherwise) && separatedBy(node.whenFalse, leading, otherwise);
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const [near, far] = leading ? [node.left, node.right] : [node.right, node.left];
    return separatedBy(near, leading, separatedBy(far, leading, otherwise));
  }
  return false;
}

function classTokens(node, literal, startBounded = true, endBounded = true) {
  node = unwrap(node);
  if (!node) return;
  const value = stringLiteral(node);
  if (value !== undefined) {
    for (const match of value.matchAll(/\S+/g)) {
      if ((!startBounded && match.index === 0) || (!endBounded && match.index + match[0].length === value.length)) continue;
      literal(`.${match[0]}`, node);
    }
  } else if (ts.isConditionalExpression(node)) {
    classTokens(node.whenTrue, literal, startBounded, endBounded);
    classTokens(node.whenFalse, literal, startBounded, endBounded);
  } else if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind;
    if (operator === ts.SyntaxKind.PlusToken) {
      classTokens(node.left, literal, startBounded, separatedBy(node.right, true, endBounded));
      classTokens(node.right, literal, separatedBy(node.left, false, startBounded), endBounded);
    } else if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
      classTokens(node.right, literal, startBounded, endBounded);
    } else if (operator === ts.SyntaxKind.BarBarToken || operator === ts.SyntaxKind.QuestionQuestionToken) {
      classTokens(node.left, literal, startBounded, endBounded);
      classTokens(node.right, literal, startBounded, endBounded);
    }
  } else if (ts.isTemplateExpression(node)) {
    // A word that touches a substitution may be just part of a class name.
    const spans = [node.head, ...node.templateSpans.map((span) => span.literal)];
    for (const [index, span] of spans.entries()) {
      for (const match of span.text.matchAll(/\S+/g)) {
        if (match.index === 0 && (index !== 0 || !startBounded)) continue;
        if (match.index + match[0].length === span.text.length && (index !== spans.length - 1 || !endBounded)) continue;
        literal(`.${match[0]}`, span);
      }
    }
  }
}

function propertyName(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node)) return stringLiteral(node.argumentExpression);
}

function isAccess(node) {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

function collectReferences(source, add) {
  function attribute(name, value, node) {
    add(dataToken(name), node);
    addValues(value);

    function addValues(expression) {
      expression = unwrap(expression);
      const literal = stringLiteral(expression);
      if (literal !== undefined) add(dataToken(name, literal), node);
      else if (expression && ts.isConditionalExpression(expression)) {
        addValues(expression.whenTrue);
        addValues(expression.whenFalse);
      }
    }
  }

  function visit(node) {
    if (ts.isJsxAttribute(node)) {
      const name = node.name.getText(source);
      if (name === 'className') classTokens(node.initializer, add);
      if (dataName.test(name)) attribute(name, node.initializer, node);
    }
    if (isAccess(node) && isAccess(node.expression) && propertyName(node.expression) === 'dataset') {
      const key = propertyName(node);
      if (key !== undefined) {
        const name = `data-${key.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}`;
        const assignment = node.parent;
        const value = ts.isBinaryExpression(assignment) && assignment.left === node
          && assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken ? assignment.right : undefined;
        if (dataName.test(name)) attribute(name, value, node);
      }
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        && isAccess(node.left) && propertyName(node.left) === 'className') {
      classTokens(node.right, add);
    }
    if (ts.isPropertyAssignment(node)) {
      const name = stringLiteral(node.name);
      if (name && variableName.test(name)) add(name, node.name);
    }
    if (ts.isStringLiteralLike(node)) {
      for (const token of cssVariables(node.text)) add(token, node);
    }
    if (ts.isCallExpression(node) && isAccess(node.expression)) {
      const method = propertyName(node.expression);
      const receiver = node.expression.expression;
      const target = isAccess(receiver) && propertyName(receiver);
      const [first, second] = node.arguments;
      const literal = stringLiteral(first);
      if (target === 'classList' && ['add', 'remove', 'replace', 'toggle', 'contains'].includes(method)) {
        for (const argument of node.arguments) classTokens(argument, add);
      } else if (['setAttribute', 'removeAttribute', 'getAttribute', 'hasAttribute', 'toggleAttribute'].includes(method)
          && literal && dataName.test(literal)) {
        attribute(literal, method === 'setAttribute' ? second : undefined, first);
      } else if (method === 'setAttribute' && literal === 'class') {
        classTokens(second, add);
      } else if (target === 'style' && ['setProperty', 'getPropertyValue', 'removeProperty'].includes(method)
          && literal && variableName.test(literal)) {
        add(literal, first);
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
}

function sourceFiles() {
  return readdirSync(sourceDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && sourceFilePattern.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => !projectPath(file).split('/').some((part) => part.startsWith('.')))
    .sort();
}

function codeOwner(source, node, known, fallback) {
  for (let parent = node; parent; parent = parent.parent) {
    if (!ts.isFunctionLike(parent) && !ts.isVariableDeclaration(parent) && !ts.isClassDeclaration(parent)) continue;
    const name = parent.name && parent.name.getText(source);
    if (!name) continue;
    const line = source.getLineAndCharacterOfPosition(parent.name.getStart(source)).line + 1;
    const candidates = known.filter((entry) => entry.label === name || entry.label === `${name}()`);
    const exact = candidates.find((entry) => entry.source_location === `L${line}`);
    if (exact) return exact;
    if (candidates.length === 1) return candidates[0];
  }
  return fallback;
}

function addStyleGraph(graph, files) {
  const ruleList = stylesheetRules();
  const cssTokens = new Set(ruleList.flatMap((rule) => [...rule.tokens]));
  const tokenNodes = new Map();
  const nodesByFile = Map.groupBy(graph.nodes, (node) => node.source_file);
  const referenceEdges = new Map();
  const rulesByToken = new Map();

  function addNode(id, label, file, line) {
    graph.nodes.push({
      id, label, norm_label: label.toLowerCase(), file_type: 'code', _origin: 'ast',
      source_file: file, source_location: `L${line}`, community_name: 'Frontend styles',
    });
    return id;
  }

  function connect(source, target, relation, file, lines, context, confidence = 'EXTRACTED') {
    const evidence = [...lines].sort((a, b) => a - b).map((line) => ({
      source_file: file, source_location: `L${line}`, confidence,
    }));
    graph.links.push({
      source, target, relation, context, ...evidence[0], also_seen: evidence,
      confidence_score: confidence === 'EXTRACTED' ? 1 : 0.85, weight: 1,
    });
  }

  for (const rule of ruleList) {
    for (const token of rule.tokens) {
      const matches = rulesByToken.get(token) ?? [];
      matches.push(rule);
      rulesByToken.set(token, matches);
    }
  }
  for (const filename of files) {
    const file = projectPath(filename);
    const source = ts.createSourceFile(file, readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true);
    const known = nodesByFile.get(file) ?? [];
    let fallback = known.find((entry) => entry.label === file.split('/').at(-1) && entry.source_location === 'L1');
    collectReferences(source, (token, node) => {
      if (!cssTokens.has(token)) return;
      if (!fallback) fallback = { id: addNode(`frontend-style:file:${file}`, file, file, 1) };
      const owner = codeOwner(source, node, known, fallback);
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      const id = `frontend-style:token:${token}`;
      if (!tokenNodes.has(token)) {
        tokenNodes.set(token, addNode(id, token, stylesheet, rulesByToken.get(token)[0].line));
      }
      const key = JSON.stringify([owner.id, id, file]);
      if (!referenceEdges.has(key)) referenceEdges.set(key, { source: owner.id, target: id, file, lines: new Set() });
      referenceEdges.get(key).lines.add(line);
    });
  }

  let ruleCount = 0;
  for (const [index, rule] of ruleList.entries()) {
    const references = [...rule.tokens].filter((token) => tokenNodes.has(token));
    if (!references.length) continue;
    const id = addNode(`frontend-style:rule:${rule.line}:${index}`, rule.label, stylesheet, rule.line);
    for (const token of references) {
      connect(tokenNodes.get(token), id, 'references', stylesheet, [rule.line], 'Token appears in CSS rule');
    }
    ruleCount += 1;
  }
  for (const { source, target, file, lines } of referenceEdges.values()) {
    connect(source, target, 'references', file, lines, 'Static style reference; verify DOM and cascade', 'INFERRED');
  }
  graph.graph.frontend_styles = { stylesheet, tokens: tokenNodes.size, rules: ruleCount, source_links: referenceEdges.size };
  return graph;
}

function rebuild() {
  const files = sourceFiles();
  const inputs = [basePath, manifestPath, resolve(root, stylesheet), ...files];
  const before = inputs.map((file) => statSync(file).mtimeMs);
  const manifest = readJson(manifestPath);
  const names = new Set(files.map(projectPath));
  // Overlay code from the same source revision as the Graphify AST.
  const staleFile = files.find((file) => {
    const recorded = manifest[projectPath(file)]?.mtime;
    return recorded === undefined || Math.abs(statSync(file).mtimeMs - recorded * 1000) > 1;
  });
  const deletedFile = Object.keys(manifest).find((file) => file.startsWith('web/src/')
    && sourceFilePattern.test(file) && !names.has(file));
  if (staleFile || deletedFile) {
    throw new Error('Waiting for Graphify to index frontend source changes');
  }

  const graph = addStyleGraph(readJson(basePath), files);
  if (inputs.some((file, index) => statSync(file).mtimeMs !== before[index])
      || sourceFiles().some((file) => !names.has(projectPath(file)))) {
    throw new Error('Frontend sources or the base graph changed during indexing');
  }
  const temporary = `${outputPath}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(graph));
    renameSync(temporary, outputPath);
  } finally {
    rmSync(temporary, { force: true });
  }
  const { tokens, rules, source_links: links } = graph.graph.frontend_styles;
  console.log(`Graphify styles: ${tokens} tokens, ${rules} CSS rules, ${links} source links`);
}

if (process.argv.includes('--watch')) {
  let timer;
  let lastError;
  const refresh = (delay = 350) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        rebuild();
        lastError = undefined;
      } catch (error) {
        if (error.message !== lastError) console.error(error.message);
        lastError = error.message;
        refresh(3000);
      }
    }, delay);
  };
  watch(sourceDir, { recursive: true }, (_event, file) => {
    if (!file || /\.(?:tsx?|css)$/.test(file)) refresh();
  });
  watch(out, (_event, file) => {
    if (!file || ['graph.json', 'manifest.json'].includes(file)) refresh();
  });
  console.log('Watching frontend sources and the Graphify base graph');
  refresh(0);
} else {
  rebuild();
}
