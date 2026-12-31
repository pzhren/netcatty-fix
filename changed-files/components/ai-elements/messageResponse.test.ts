import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

test('messageResponse does not statically import Shiki', () => {
  const source = readFileSync(new URL('./messageResponse.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from ['"]@streamdown\/code['"]/);
  assert.match(source, /from ['"]@streamdown\/cjk['"]/);
  assert.match(source, /hasMarkdownCodeFence/);
  assert.match(source, /warmAiCodeHighlighter/);
  assert.match(source, /scheduleWhenAiComposerIdle/);
});

test('Shiki lives in an isolated plugin module', () => {
  const plugin = readFileSync(new URL('./streamdownCodePlugin.ts', import.meta.url), 'utf8');
  const warmup = readFileSync(new URL('./streamdownCodeWarmup.ts', import.meta.url), 'utf8');
  assert.match(plugin, /from ['"]@streamdown\/code['"]/);
  assert.match(warmup, /import\('\.\/streamdownCodePlugin'\)/);
  assert.doesNotMatch(warmup, /from ['"]@streamdown\/code['"]/);
});

test('messageResponse enables KaTeX math plugin and imports its CSS', () => {
  const source = readFileSync(new URL('./messageResponse.tsx', import.meta.url), 'utf8');
  assert.match(source, /createMathPlugin\(\{\s*singleDollarTextMath:\s*true\s*\}\)/);
  assert.match(source, /import ['"]katex\/dist\/katex\.min\.css['"]/);
  assert.match(source, /math:\s*MATH_PLUGIN/);
});

test('math plugin pipeline renders single-dollar inline and $$ block LaTeX to .katex nodes', async () => {
  const [{ unified }, { default: remarkParse }, { default: remarkRehype }, { createMathPlugin }] =
    await Promise.all([
      import('unified'),
      import('remark-parse'),
      import('remark-rehype'),
      import('@streamdown/math'),
    ]);
  const mathPlugin = createMathPlugin({ singleDollarTextMath: true });
  const sample = String.raw`前进到 A 点需要 $5N \times 4 \times 17\text{ms}$ 的时间。

物理步长 $\Delta t$ 固定（417 ms）不变。

$$S = \sum_{i=1}^{N} \Delta t_i$$`;

  const processor = unified()
    .use(remarkParse)
    .use([mathPlugin.remarkPlugin as never])
    .use(remarkRehype)
    .use([mathPlugin.rehypePlugin as never]);
  const parsed = processor.parse(sample);
  const tree = processor.runSync(parsed) as { children?: unknown[] };

  const katexCount: number[] = [];
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const n = node as { tagName?: string; properties?: { className?: unknown } | Record<string, unknown>; children?: unknown[] };
    const cls = (n.properties as { className?: unknown })?.className;
    const classes = Array.isArray(cls) ? cls.join(' ') : typeof cls === 'string' ? cls : '';
    if (typeof classes === 'string' && classes.split(/\s+/).includes('katex')) katexCount.push(1);
    for (const child of n.children ?? []) visit(child);
  };
  visit(tree);
  assert.equal(katexCount.length, 3, 'expected 2 inline + 1 display math blocks to render via KaTeX');

  // Assert KaTeX rendered actual operator glyphs (proves backslashes survived).
  const texts: string[] = [];
  const collectText = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const n = node as { value?: unknown; children?: unknown[] };
    if (typeof n.value === 'string') texts.push(n.value);
    for (const child of n.children ?? []) collectText(child);
  };
  collectText(tree);
  const joined = texts.join(' ');
  assert.ok(joined.includes('Δ'), `expected Δ glyph in KaTeX output, got: ${joined.slice(0, 200)}`);
  assert.ok(joined.includes('∑'), `expected ∑ glyph in KaTeX output, got: ${joined.slice(0, 200)}`);
});
