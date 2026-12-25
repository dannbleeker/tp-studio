// Markdown -> HTML for the bundled doc pages (`build-docs-bundle.mjs`). The
// sources are written for GitHub, so two GitHub behaviours have to be
// reproduced: headings get slug ids (marked emits none, which left every TOC
// link dead), and repo-relative links have to leave for the repo (the pages
// are served from the app's origin, where those paths don't exist).

import { Marked } from 'marked';

const REPO_BLOB = 'https://github.com/dannbleeker/tp-studio/blob/main/';

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };

/** GitHub's heading slug: lowercase, drop punctuation, one hyphen per space. */
const slugify = (text) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /g, '-');

const isRepoRelative = (href) => !/^([a-z][a-z0-9+.-]*:|#|\/)/i.test(href);

export function renderDocMarkdown(markdown) {
  // Per page: a repeated heading gets -1, -2, ... as on GitHub.
  const used = new Set();
  const uniqueSlug = (base) => {
    let slug = base;
    for (let n = 1; used.has(slug); n++) slug = `${base}-${n}`;
    used.add(slug);
    return slug;
  };
  const marked = new Marked({
    walkTokens(token) {
      if ((token.type === 'link' || token.type === 'image') && isRepoRelative(token.href)) {
        token.href = new URL(token.href, REPO_BLOB).href;
      }
    },
    renderer: {
      heading({ tokens, depth }) {
        const html = this.parser.parseInline(tokens);
        const text = html
          .replace(/<[^>]*>/g, '')
          .replace(/&(amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e]);
        return `<h${depth} id="${uniqueSlug(slugify(text))}">${html}</h${depth}>\n`;
      },
    },
  });
  return marked.parse(markdown);
}
