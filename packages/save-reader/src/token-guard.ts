import { SaveReadError } from './errors.js';

const LT = 0x3c; // <
const GT = 0x3e; // >
const BANG = 0x21; // !
const QMARK = 0x3f; // ?
const DQ = 0x22; // "
const SQ = 0x27; // '
const DASH = 0x2d; // -
const RSQB = 0x5d; // ]
const LSQB = 0x5b; // [

const enum S {
  Text,
  Open, // just after '<'
  Bang, // after '<!', deciding between comment, CDATA and declaration
  Tag,
  Quote, // attribute value inside a tag
  Comment,
  Cdata,
  Pi,
  Decl,
}

/**
 * Bounds the length of any single XML token before text reaches the SAX parser, which would
 * otherwise buffer a whole tag, attribute value, text node, comment, CDATA section or processing
 * instruction in memory however large it is.
 *
 * Tokens are delimited the way XML delimits them, not by the first `>`: a `>` inside a quoted
 * attribute value, a comment, a CDATA section or a declaration's internal subset does not end the
 * token, so it cannot be used to slip a huge token past the guard. One pass over the characters,
 * state kept across chunks. Real 9.00 saves peak at ~1.4 k characters per token
 * (docs/save-schema-x4-9.00.md); the default limit is 1 Mi characters.
 */
export class TokenGuard {
  readonly #max: number;
  #run = 0;
  #state: S = S.Text;
  #quote = 0;
  #bang = '';
  /** Last two characters seen inside comment / CDATA / PI, to find their terminators. */
  #p1 = 0;
  #p2 = 0;
  #declDepth = 0;

  constructor(maxTokenChars: number) {
    this.#max = maxTokenChars;
  }

  scan(text: string): void {
    const n = text.length;
    for (let i = 0; i < n; i++) {
      const c = text.charCodeAt(i);
      switch (this.#state) {
        case S.Text:
          if (c === LT) this.#enter(S.Open);
          else this.#count();
          break;
        case S.Open:
          this.#count();
          if (c === BANG) {
            this.#state = S.Bang;
            this.#bang = '';
          } else if (c === QMARK) this.#enterBody(S.Pi);
          else if (c === GT) this.#enter(S.Text);
          else {
            this.#state = S.Tag;
            if (c === DQ || c === SQ) this.#openQuote(c);
          }
          break;
        case S.Bang:
          this.#count();
          this.#bang += text[i];
          if (this.#bang === '--') this.#enterBody(S.Comment);
          else if (this.#bang === '[CDATA[') this.#enterBody(S.Cdata);
          else if (!'--'.startsWith(this.#bang) && !'[CDATA['.startsWith(this.#bang)) {
            this.#state = S.Decl;
            this.#declDepth = 0;
            for (let k = 0; k < this.#bang.length; k++) this.#decl(this.#bang.charCodeAt(k));
          }
          break;
        case S.Tag:
          if (c === GT) this.#enter(S.Text);
          else {
            this.#count();
            if (c === DQ || c === SQ) this.#openQuote(c);
          }
          break;
        case S.Quote:
          this.#count();
          if (c === this.#quote) this.#state = S.Tag;
          break;
        case S.Comment:
          if (c === GT && this.#p1 === DASH && this.#p2 === DASH) this.#enter(S.Text);
          else this.#body(c);
          break;
        case S.Cdata:
          if (c === GT && this.#p1 === RSQB && this.#p2 === RSQB) this.#enter(S.Text);
          else this.#body(c);
          break;
        case S.Pi:
          if (c === GT && this.#p1 === QMARK) this.#enter(S.Text);
          else this.#body(c);
          break;
        case S.Decl:
          this.#count();
          this.#decl(c);
          break;
      }
    }
  }

  #decl(c: number): void {
    if (this.#quote !== 0) {
      if (c === this.#quote) this.#quote = 0;
    } else if (c === DQ || c === SQ) this.#quote = c;
    else if (c === LSQB) this.#declDepth++;
    else if (c === RSQB) this.#declDepth = Math.max(0, this.#declDepth - 1);
    else if (c === GT && this.#declDepth === 0) this.#enter(S.Text);
  }

  #openQuote(c: number): void {
    this.#state = S.Quote;
    this.#quote = c;
  }

  #enter(state: S): void {
    this.#state = state;
    this.#run = 0;
    this.#quote = 0;
  }

  #enterBody(state: S): void {
    this.#state = state;
    this.#p1 = 0;
    this.#p2 = 0;
  }

  #body(c: number): void {
    this.#count();
    this.#p2 = this.#p1;
    this.#p1 = c;
  }

  #count(): void {
    if (++this.#run > this.#max) {
      throw new SaveReadError('LIMIT_EXCEEDED', `Token XML maior que o limite (${this.#max} caracteres).`, { maxTokenChars: this.#max });
    }
  }
}
