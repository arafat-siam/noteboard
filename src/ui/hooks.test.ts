import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const sources = import.meta.glob('../**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

/** Hooks called after a statement that may already have returned: React then removes the whole app. */
function lateHooks(name: string, source: string): string[] {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const find = (node: ts.Node, test: (n: ts.Node) => boolean): ts.Node | undefined =>
    test(node) ? node : ts.isFunctionLike(node) ? undefined : ts.forEachChild(node, (c) => find(c, test));
  const isHook = (n: ts.Node) => ts.isCallExpression(n) && /(^|\.)use[A-Z]\w*$/.test(n.expression.getText(file));
  const visit = (node: ts.Node) => {
    if (ts.isFunctionLike(node) && 'body' in node && node.body && ts.isBlock(node.body as ts.Node)) {
      let returned = false;
      for (const statement of (node.body as ts.Block).statements) {
        const hook = returned && find(statement, isHook);
        if (hook) found.push(`${name}:${file.getLineAndCharacterOfPosition(hook.getStart(file)).line + 1}`);
        returned ||= !!find(statement, ts.isReturnStatement);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe('components', () => {
  it('never call a hook after an early return', () => {
    expect(lateHooks('a.tsx', 'function A(p) { if (p.small) return null; const [x] = useState(0); return x; }')).toEqual(['a.tsx:1']);
    expect(lateHooks('a.tsx', 'function A(p) { const [x] = useState(() => { return 0; }); if (p.small) return null; return x; }')).toEqual([]);
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    expect(Object.entries(sources).flatMap(([name, source]) => lateHooks(name, source))).toEqual([]);
  });
});
