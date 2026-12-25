import { describe, expect, it } from 'vitest';
// @ts-expect-error — .mjs ESM module without a .d.ts; tested for behaviour.
import { renderDocMarkdown } from '../../scripts/lib/docsMarkdown.mjs';

describe('renderDocMarkdown', () => {
  it('gives headings GitHub-style ids, de-duplicating repeats', () => {
    const html = renderDocMarkdown(
      '## Settings & themes\n\n## Saving, exporting, and `sharing`\n\n## Tips\n\n## Tips\n\n## Tips'
    );
    const ids = [...(html as string).matchAll(/ id="([^"]*)"/g)].map((m) => m[1]);
    expect(ids).toEqual([
      'settings--themes',
      'saving-exporting-and-sharing',
      'tips',
      'tips-1',
      'tips-2',
    ]);
  });

  it('sends repo-relative links to GitHub and leaves the others alone', () => {
    const html = renderDocMarkdown(
      '[l](LICENSE) [a](#tips) [w](https://example.com) [m](mailto:a@b.c)'
    );
    expect(html).toContain('href="https://github.com/dannbleeker/tp-studio/blob/main/LICENSE"');
    expect(html).toContain('href="#tips"');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('href="mailto:a@b.c"');
  });
});
