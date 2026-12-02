import { headerAliases } from '@leyyo/core';
import { Node, SyntaxKind, type SourceFile } from 'ts-morph';
import { convertMarkers } from './convert-record.ts';

/** A header name a converted file reads, renamed: its line and what changed. */
interface HeaderRename {
  readonly line: number;
  readonly what: string;
}

/**
 * The request headers a converted class reads under their `X-` form (`headers['x-api-key']`,
 * `@Header('X-Api-Key')`, `req.header('x-api-key')`): Leyyo renames the `X-` aliases of its own
 * headers to their plain names when a request comes in (`headerAliases` of `@leyyo/core`, RFC
 * 6648), so the converted code reads the plain name (`api-key`), or it would never find the
 * header (cli-541). Headers the core does not alias (`x-tenant`) arrive as they came and stay.
 * @see RFC 6648 3
 */
export interface RequestHeaders {
  /**
   * Renames the header names `sf` reads to the names Leyyo keeps; the code inside the regions
   * of the converter (`file` is the path of `sf` in the project) stays as it is.
   */
  rename(sf: SourceFile, file: string): HeaderRename[];
}

/** The methods that read one header by its name: `req.header('x')`, `headers.get('x')`. */
const READERS = new Set(['header', 'getHeader']);
/** The decorators that read one header by its name. */
const DECORATORS = new Set(['Header', 'Headers']);

class RequestHeadersImpl implements RequestHeaders {
  rename(sf: SourceFile, file: string): HeaderRename[] {
    const regions: [number, number][] = [];
    const open = new Map<number, number>();
    for (const m of convertMarkers.parse(sf.getFullText(), file)) {
      if (m.role === 'start') {
        open.set(m.id, m.line);
      } else if (m.role === 'end') {
        regions.push([open.get(m.id) ?? m.line, m.line]);
      }
    }
    const edits: { start: number; end: number; text: string; line: number; what: string }[] = [];
    for (const node of sf.getDescendants()) {
      if (!Node.isStringLiteral(node) && !Node.isNoSubstitutionTemplateLiteral(node)) {
        continue;
      }
      const value = node.getLiteralText();
      const plain = headerAliases.nameOf(value);
      const line = node.getStartLineNumber();
      if (
        plain === undefined ||
        plain === value.toLowerCase() ||
        !this._isHeaderRead(node) ||
        regions.some(([from, to]) => line > from && line < to)
      ) {
        continue;
      }
      const quote = node.getText().charAt(0);
      edits.push({
        start: node.getStart(),
        end: node.getEnd(),
        text: `${quote}${plain}${quote}`,
        line,
        what: `the header ${value} → ${plain}: Leyyo reads the X- form of its own headers by the plain name (RFC 6648)`,
      });
    }
    if (edits.length === 0) {
      return [];
    }
    let text = sf.getFullText();
    for (const e of [...edits].sort((a, b) => b.start - a.start)) {
      text = `${text.slice(0, e.start)}${e.text}${text.slice(e.end)}`;
    }
    sf.replaceWithText(text);
    return edits.map((e) => ({ line: e.line, what: e.what }));
  }

  /** Whether a string is the name of a header read from a request. */
  private _isHeaderRead(node: Node): boolean {
    const parent = node.getParent();
    if (Node.isElementAccessExpression(parent) && parent.getArgumentExpression() === node) {
      return /\bheaders$/i.test(parent.getExpression().getText().replace(/\?$/, ''));
    }
    if (!Node.isCallExpression(parent) || parent.getArguments()[0] !== node) {
      return false;
    }
    const callee = parent.getExpression();
    if (Node.isIdentifier(callee)) {
      return (
        DECORATORS.has(callee.getText()) && parent.getParent()?.getKind() === SyntaxKind.Decorator
      );
    }
    if (Node.isPropertyAccessExpression(callee)) {
      const name = callee.getName();
      return (
        READERS.has(name) ||
        (name === 'get' && /\bheaders$/i.test(callee.getExpression().getText()))
      );
    }
    return false;
  }
}

/** The request headers a converted class reads, under the names Leyyo keeps. */
export const requestHeaders: RequestHeaders = new RequestHeadersImpl();
