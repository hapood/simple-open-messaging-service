import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [path] : [];
  });
}

// Runtime configuration has one explicit file/database boundary. Do not let a
// new module silently reintroduce a second, inherited configuration source.
test('SOMS runtime and startup tools do not consume process environment configuration', () => {
  const paths = [
    ...sourceFiles(join(root, 'src')),
    ...['migrate-db.ts', 'reset-admin-password.ts'].map(
      (name) => join(root, 'scripts', name),
    ),
    join(root, 'drizzle.config.ts'),
  ];
  const violations = [];
  for (const path of paths) {
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    function visit(node) {
      const property = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)
          ? node.argumentExpression.text
          : null;
      if (property === 'env') {
        const owner = node.expression.getText(source);
        if (owner === 'process' || owner === 'globalThis.process') {
          violations.push(`${relative(root, path)}: ${node.getText(source)}`);
        }
      }
      if (ts.isStringLiteral(node) && /^dotenv(?:\/|$)/.test(node.text)) {
        violations.push(`${relative(root, path)}: dotenv loader`);
      }
      if (ts.isBindingElement(node) && (node.propertyName ?? node.name).getText(source) === 'env') {
        const declaration = node.parent.parent;
        if (ts.isVariableDeclaration(declaration) && declaration.initializer?.getText(source) === 'process') {
          violations.push(`${relative(root, path)}: destructured process environment`);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  assert.deepEqual(violations, []);
});
