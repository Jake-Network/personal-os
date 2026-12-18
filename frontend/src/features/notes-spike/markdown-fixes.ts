import { type JSONContent } from '@tiptap/core';
import { CodeBlock } from '@tiptap/extension-code-block';
import { HardBreak } from '@tiptap/extension-hard-break';
import { Heading } from '@tiptap/extension-heading';
import { Highlight } from '@tiptap/extension-highlight';
import { HorizontalRule } from '@tiptap/extension-horizontal-rule';
import { Image } from '@tiptap/extension-image';
import { Bold } from '@tiptap/extension-bold';
import { Italic } from '@tiptap/extension-italic';
import { Link } from '@tiptap/extension-link';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Strike } from '@tiptap/extension-strike';
import { Table, TableCell, TableHeader } from '@tiptap/extension-table';

/*
 * Stock @tiptap/markdown 3.35.2 loses content in the cases below (measured in markdown-roundtrip.test.ts).
 * Each override is the smallest change that makes the D2 must-not-lose set round-trip.
 */

/**
 * The stock list renderer puts a non-paragraph child on the line right after the item's text. A table, image or heading
 * there is read as part of that paragraph, so these blocks ask for a blank line first.
 */
const inListItem = (ctx: { parentType?: string | null }) => (ctx.parentType === 'listItem' || ctx.parentType === 'taskItem' ? '\n' : '');

/** True when every `)` closes an earlier `(`: markdown accepts such a destination as written. */
function balanced(url: string): boolean {
  let depth = 0;
  for (const char of url) {
    if (char === '(') depth += 1;
    else if (char === ')' && (depth -= 1) < 0) return false;
  }
  return depth === 0;
}

/**
 * A link or image destination that cannot end the `(...)` early or split on a space. Parentheses are percent-encoded
 * only when unbalanced, so ordinary URLs such as `.../Foo_(bar)` are stored unchanged.
 */
export function markdownUrl(url: string): string {
  const spaced = url.replace(/[\s<>]/g, char => encodeURIComponent(char));
  return balanced(spaced) ? spaced : spaced.replace(/\(/g, '%28').replace(/\)/g, '%29');
}

/**
 * `"  \n"` is only a line break between two pieces of text. At the start or end of a paragraph, or doubled, it parses
 * as trailing spaces or a paragraph break, so those breaks are written as `<br>`.
 */
function explicitBreaks(rendered: string): string {
  return rendered
    .replace(/(?: {2}\n){2,}/g, run => '<br>'.repeat(run.length / 3))
    .replace(/^ {2}\n/, '<br>')
    .replace(/ {2}\n$/, '<br>');
}

/** A paragraph line that would re-parse as a heading, list item, rule, setext underline, table row or indented code. */
function escapeBlockStart(line: string): string {
  return line
    .replace(/^( {0,3})(#{1,6})(?=\s|$)/, '$1\\$2')
    .replace(/^( {0,3})([-+])(?=\s|$)/, '$1\\$2')
    .replace(/^( {0,3})(\d{1,9})([.)])(?=\s|$)/, '$1$2\\$3')
    .replace(/^( {0,3})([-=])(?=\2*\s*$)/, '$1\\$2')
    .replace(/^( {0,3})\|/, '$1\\|')
    .replace(/^(?: {4}|\t)/, indent => (indent === '\t' ? '&#9;' : '&#32;   '));
}

/**
 * The stock renderer writes an empty paragraph as nothing and lets blank-line counting stand in for it, which loses
 * empty paragraphs next to non-paragraph blocks. Every empty paragraph gets the `&nbsp;` marker the parser already
 * reads back as empty (fromMarkdown also clears the marker where the parser leaves it as text, such as a list item).
 * A table cell is the exception: its single paragraph is implied.
 */
export const PageParagraph = Paragraph.extend({
  renderMarkdown(node, helpers, ctx) {
    // A paragraph holding only line breaks would be a bare `<br>` line, which parses as an HTML block: export it as empty.
    const blank = !node.content?.length || node.content.every((child: JSONContent) => child.type === 'hardBreak');
    if (blank) return ctx.parentType?.startsWith('table') ? '' : '&nbsp;';
    const rendered: string = this.parent?.(node, helpers, ctx) ?? '';
    return explicitBreaks(rendered).split('\n').map(escapeBlockStart).join('\n');
  },
});

/** A fence longer than any backtick run in the code, so code that contains ``` survives. */
export const PageCodeBlock = CodeBlock.extend({
  renderMarkdown(node, helpers) {
    const text: string = (node.content ?? []).map((child: { text?: string }) => child.text ?? '').join('');
    const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map(run => run.length));
    const fence = '`'.repeat(longest + 1);
    const language = node.attrs?.language || '';
    return node.content ? [fence + language, helpers.renderChildren(node.content), fence].join('\n') : `${fence}${language}\n\n${fence}`;
  },
});

/** `<br>` (the form a line break takes inside a table cell) parses without a DOM, so server and browser agree. */
export const PageHardBreak = HardBreak.extend({
  markdownTokenizer: {
    name: 'br',
    level: 'inline',
    start: src => src.search(/<br\s*\/?>/i),
    tokenize(src) {
      const match = /^<br\s*\/?>/i.exec(src);
      return match ? { type: 'br', raw: match[0] } : undefined;
    },
  },
});

/** The stock tokenizer rejects any `=` inside a highlight. */
export const PageHighlight = Highlight.extend({
  markdownTokenizer: {
    name: 'highlight',
    level: 'inline',
    start: src => src.indexOf('=='),
    tokenize(src, _tokens, lexer) {
      const match = /^==(?!\s)((?:\\.|[^=\\]|=(?!=))+?)(?<!\s)==(?!=)/.exec(src);
      return match ? { type: 'highlight', raw: match[0], text: match[1], tokens: lexer.inlineTokens(match[1]) } : undefined;
    },
  },
});

/*
 * CommonMark's flanking rule refuses emphasis when punctuation sits next to a letter, which Korean does constantly:
 * `**"인용"**이라고` or `한글**(주의)**는`. These tokenizers accept delimiters that hug non-space text on the inside.
 * The body consumes backslash escapes in pairs, so a closing delimiter is never itself escaped.
 */
export const PageBold = Bold.extend({
  markdownTokenizer: {
    name: 'strong',
    level: 'inline',
    start: src => src.indexOf('**'),
    tokenize(src, _tokens, lexer) {
      const match = /^\*\*(?![\s*])((?:\\.|[^\\*]|\*(?!\*)|\*\*\*)+?)(?<!\s)\*\*(?!\*)/.exec(src);
      return match ? { type: 'strong', raw: match[0], text: match[1], tokens: lexer.inlineTokens(match[1]) } : undefined;
    },
  },
});

export const PageItalic = Italic.extend({
  markdownTokenizer: {
    name: 'em',
    level: 'inline',
    start: src => src.indexOf('*'),
    tokenize(src, _tokens, lexer) {
      const match = /^\*(?![\s*])((?:\\.|[^\\*]|\*\*(?:\\.|[^\\*])+?\*\*)+?)(?<![\s*])\*(?!\*)/.exec(src);
      return match ? { type: 'em', raw: match[0], text: match[1], tokens: lexer.inlineTokens(match[1]) } : undefined;
    },
  },
});

/** Simple table: one paragraph per cell, because a GFM cell cannot hold blocks. Line breaks inside a cell are hard breaks. */
export const PageTableCell = TableCell.extend({ content: 'paragraph' });
export const PageTableHeader = TableHeader.extend({ content: 'paragraph' });

/** The stock renderer pads the table with blank lines, which come back as an extra empty paragraph between two tables. */
export const PageTable = Table.extend({
  renderMarkdown(node, helpers, ctx) {
    const rendered: string = this.parent?.(node, helpers, ctx) ?? '';
    return inListItem(ctx) + rendered.replace(/^\n+|\n+$/g, '');
  },
});

export const PageStrike = Strike.extend({
  markdownTokenizer: {
    name: 'del',
    level: 'inline',
    start: src => src.indexOf('~~'),
    tokenize(src, _tokens, lexer) {
      const match = /^~~(?![\s~])((?:\\.|[^\\~]|~(?!~))+?)(?<!\s)~~(?!~)/.exec(src);
      return match ? { type: 'del', raw: match[0], text: match[1], tokens: lexer.inlineTokens(match[1]) } : undefined;
    },
  },
});

/**
 * A heading is one markdown line: a line break inside it becomes `<br>`, an empty heading keeps its marker, and a
 * trailing run of `#` is escaped so it is not read as the closing sequence.
 */
export const PageHeading = Heading.extend({
  renderMarkdown(node, helpers, ctx) {
    if (!node.content?.length) return inListItem(ctx) + '#'.repeat(Number(node.attrs?.level) || 1);
    const rendered: string = this.parent?.(node, helpers, ctx) ?? '';
    return inListItem(ctx) + rendered.replace(/ {2}\n/g, '<br>').replace(/(\s)(#+\s*)$/, '$1\\$2');
  },
});

/** Inside a list item `---` directly under a paragraph is a setext heading underline; `***` is never one. */
export const PageHorizontalRule = HorizontalRule.extend({
  renderMarkdown: (_node, _helpers, ctx) => (ctx.parentType === 'doc' ? '---' : '***'),
});

/** The stock renderer writes alt, title and destination raw, so a bracket, quote, space or parenthesis breaks the image syntax. */
export const PageImage = Image.extend({
  parseMarkdown: (token, helpers) => helpers.createNode('image', { src: token.href, title: token.title || null, alt: token.text || null }),
  renderMarkdown: (node, _helpers, ctx) => {
    const alt = String(node.attrs?.alt ?? '')
      .replace(/\s*\n\s*/g, ' ')
      .replace(/[\\[\]]/g, '\\$&');
    const src = markdownUrl(String(node.attrs?.src ?? ''));
    const title = String(node.attrs?.title ?? '').replace(/[\\"]/g, '\\$&');
    return inListItem(ctx) + (title ? `![${alt}](${src} "${title}")` : `![${alt}](${src})`);
  },
});

/** Same destination and title escaping for links as for images. */
export const PageLink = Link.extend({
  renderMarkdown: (node, helpers) => {
    const href = markdownUrl(String(node.attrs?.href ?? ''));
    const title = String(node.attrs?.title ?? '').replace(/[\\"]/g, '\\$&');
    const text = helpers.renderChildren(node);
    return title ? `[${text}](${href} "${title}")` : `[${text}](${href})`;
  },
});
