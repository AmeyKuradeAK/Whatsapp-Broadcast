// Evaluator for the DynamoDB expression subset that packages/db builds:
//   conditions and filters: attribute_exists, attribute_not_exists, begins_with, =, <>, <, <=, >,
//   >=, BETWEEN, AND, OR, NOT, parentheses;
//   updates: SET (plain values), ADD (numbers), REMOVE.
// Names must be #placeholders and values :placeholders, as in DynamoDB. Unused placeholders and
// missing ones are validation errors, the same as in the service.

/** One stored item. pk and sk are declared so that they can be read with dot access. */
export interface Item {
  pk?: unknown;
  sk?: unknown;
  [name: string]: unknown;
}

export function validationError(message: string): Error {
  const error = new Error(message);
  error.name = 'ValidationException';
  return error;
}

type Token =
  | { kind: 'name'; text: string }
  | { kind: 'value'; text: string }
  | { kind: 'word'; text: string }
  | { kind: 'op'; text: string }
  | { kind: 'punct'; text: string };

const TOKEN =
  /\s*(#[A-Za-z_][A-Za-z0-9_]*|:[A-Za-z0-9_]+|[A-Za-z_][A-Za-z0-9_]*|<>|<=|>=|=|<|>|\(|\)|,)/y;

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let pos = 0;
  while (pos < source.length) {
    if (/^\s*$/.test(source.slice(pos))) break;
    TOKEN.lastIndex = pos;
    const match = TOKEN.exec(source);
    const text = match?.[1];
    if (!text) throw validationError('Invalid expression syntax');
    if (text.startsWith('#')) tokens.push({ kind: 'name', text });
    else if (text.startsWith(':')) tokens.push({ kind: 'value', text });
    else if (/^[A-Za-z_]/.test(text)) tokens.push({ kind: 'word', text });
    else if (['=', '<>', '<', '<=', '>', '>='].includes(text)) tokens.push({ kind: 'op', text });
    else tokens.push({ kind: 'punct', text });
    pos = TOKEN.lastIndex;
  }
  return tokens;
}

export interface Placeholders {
  names: Readonly<Record<string, string>>;
  values: Readonly<Record<string, unknown>>;
}

type Operand = { kind: 'path'; name: string } | { kind: 'value'; name: string };

type Node =
  | { t: 'and' | 'or'; a: Node; b: Node }
  | { t: 'not'; a: Node }
  | { t: 'exists'; name: string; want: boolean }
  | { t: 'cmp'; op: string; left: Operand; right: Operand }
  | { t: 'between'; value: Operand; low: Operand; high: Operand }
  | { t: 'begins'; path: Operand; prefix: Operand };

/** Parser state. `used` records each placeholder that an expression references. */
class Parser {
  private pos = 0;
  readonly used = new Set<string>();
  private readonly tokens: Token[];
  private readonly placeholders: Placeholders;

  constructor(tokens: Token[], placeholders: Placeholders) {
    this.tokens = tokens;
    this.placeholders = placeholders;
  }

  done(): boolean {
    return this.pos >= this.tokens.length;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private next(): Token {
    const token = this.tokens[this.pos];
    if (!token) throw validationError('Unexpected end of expression');
    this.pos += 1;
    return token;
  }

  private isWord(word: string): boolean {
    const token = this.peek();
    return token?.kind === 'word' && token.text.toUpperCase() === word.toUpperCase();
  }

  private expectPunct(text: string): void {
    const token = this.next();
    if (token.kind !== 'punct' || token.text !== text)
      throw validationError('Expected punctuation');
  }

  private expectWord(word: string): void {
    if (!this.isWord(word)) throw validationError(`Expected ${word}`);
    this.pos += 1;
  }

  parseCondition(): Node {
    return this.parseOr();
  }

  private parseOr(): Node {
    let left = this.parseAnd();
    while (this.isWord('OR')) {
      this.pos += 1;
      left = { t: 'or', a: left, b: this.parseAnd() };
    }
    return left;
  }

  private parseAnd(): Node {
    let left = this.parseNot();
    while (this.isWord('AND')) {
      this.pos += 1;
      left = { t: 'and', a: left, b: this.parseNot() };
    }
    return left;
  }

  private parseNot(): Node {
    if (this.isWord('NOT')) {
      this.pos += 1;
      return { t: 'not', a: this.parseNot() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): Node {
    const token = this.peek();
    if (token?.kind === 'punct' && token.text === '(') {
      this.pos += 1;
      const inner = this.parseOr();
      this.expectPunct(')');
      return inner;
    }
    if (this.isWord('attribute_exists') || this.isWord('attribute_not_exists')) {
      const want = this.isWord('attribute_exists');
      this.pos += 1;
      this.expectPunct('(');
      const path = this.parseOperand();
      this.expectPunct(')');
      if (path.kind !== 'path') throw validationError('attribute function needs a name');
      return { t: 'exists', name: this.resolveName(path.name), want };
    }
    if (this.isWord('begins_with')) {
      this.pos += 1;
      this.expectPunct('(');
      const path = this.parseOperand();
      this.expectPunct(',');
      const prefix = this.parseOperand();
      this.expectPunct(')');
      return { t: 'begins', path, prefix };
    }
    const left = this.parseOperand();
    if (this.isWord('BETWEEN')) {
      this.pos += 1;
      const low = this.parseOperand();
      this.expectWord('AND');
      const high = this.parseOperand();
      return { t: 'between', value: left, low, high };
    }
    const op = this.next();
    if (op.kind !== 'op') throw validationError('Expected a comparison operator');
    return { t: 'cmp', op: op.text, left, right: this.parseOperand() };
  }

  parseOperand(): Operand {
    const token = this.next();
    if (token.kind === 'name') {
      this.resolveName(token.text);
      return { kind: 'path', name: token.text };
    }
    if (token.kind === 'value') {
      this.resolveValue(token.text);
      return { kind: 'value', name: token.text };
    }
    throw validationError('Expression operand must be a #name or a :value placeholder');
  }

  resolveName(placeholder: string): string {
    const attribute = this.placeholders.names[placeholder];
    if (attribute === undefined) throw validationError('Expression attribute name is not defined');
    this.used.add(placeholder);
    return attribute;
  }

  resolveValue(placeholder: string): unknown {
    if (!(placeholder in this.placeholders.values)) {
      throw validationError('Expression attribute value is not defined');
    }
    this.used.add(placeholder);
    return this.placeholders.values[placeholder];
  }

  parseUpdate(): Array<{ action: 'SET' | 'ADD' | 'REMOVE'; name: string; value?: unknown }> {
    const actions: Array<{ action: 'SET' | 'ADD' | 'REMOVE'; name: string; value?: unknown }> = [];
    while (!this.done()) {
      const keyword = this.next();
      if (keyword.kind !== 'word')
        throw validationError('Update clause must start with SET, ADD or REMOVE');
      const action = keyword.text.toUpperCase();
      if (action !== 'SET' && action !== 'ADD' && action !== 'REMOVE') {
        throw validationError('Unsupported update clause');
      }
      let more = true;
      while (more) {
        const pathToken = this.next();
        if (pathToken.kind !== 'name') throw validationError('Update target must be a #name');
        const name = this.resolveName(pathToken.text);
        if (action === 'REMOVE') {
          actions.push({ action, name });
        } else if (action === 'ADD') {
          const valueToken = this.next();
          if (valueToken.kind !== 'value') throw validationError('ADD needs a :value');
          actions.push({ action, name, value: this.resolveValue(valueToken.text) });
        } else {
          const eq = this.next();
          if (eq.kind !== 'op' || eq.text !== '=') throw validationError('SET needs =');
          const valueToken = this.next();
          if (valueToken.kind !== 'value') throw validationError('SET needs a :value');
          actions.push({ action, name, value: this.resolveValue(valueToken.text) });
        }
        const sep = this.peek();
        more = sep?.kind === 'punct' && sep.text === ',';
        if (more) this.pos += 1;
      }
    }
    return actions;
  }
}

function operandValue(operand: Operand, item: Item, placeholders: Placeholders): unknown {
  if (operand.kind === 'value') return placeholders.values[operand.name];
  const attribute = placeholders.names[operand.name];
  return attribute === undefined ? undefined : item[attribute];
}

function compareValues(op: string, left: unknown, right: unknown): boolean {
  if (left === undefined || right === undefined) return false;
  // DynamoDB compares booleans for equality (the only ordering it allows on them is none).
  if (typeof left === 'boolean' && typeof right === 'boolean') {
    if (op === '=') return left === right;
    if (op === '<>') return left !== right;
    return false;
  }
  const sameType =
    typeof left === typeof right && (typeof left === 'number' || typeof left === 'string');
  if (!sameType) return op === '<>';
  switch (op) {
    case '=':
      return left === right;
    case '<>':
      return left !== right;
    case '<':
      return (left as number | string) < (right as number | string);
    case '<=':
      return (left as number | string) <= (right as number | string);
    case '>':
      return (left as number | string) > (right as number | string);
    case '>=':
      return (left as number | string) >= (right as number | string);
    default:
      return false;
  }
}

function evaluate(node: Node, item: Item, placeholders: Placeholders): boolean {
  switch (node.t) {
    case 'and':
      return evaluate(node.a, item, placeholders) && evaluate(node.b, item, placeholders);
    case 'or':
      return evaluate(node.a, item, placeholders) || evaluate(node.b, item, placeholders);
    case 'not':
      return !evaluate(node.a, item, placeholders);
    case 'exists': {
      const present = item[node.name] !== undefined;
      return present === node.want;
    }
    case 'cmp':
      return compareValues(
        node.op,
        operandValue(node.left, item, placeholders),
        operandValue(node.right, item, placeholders),
      );
    case 'between': {
      const value = operandValue(node.value, item, placeholders);
      return (
        compareValues('>=', value, operandValue(node.low, item, placeholders)) &&
        compareValues('<=', value, operandValue(node.high, item, placeholders))
      );
    }
    case 'begins': {
      const value = operandValue(node.path, item, placeholders);
      const prefix = operandValue(node.prefix, item, placeholders);
      return typeof value === 'string' && typeof prefix === 'string' && value.startsWith(prefix);
    }
  }
}

function assertAllUsed(placeholders: Placeholders, used: Set<string>): void {
  for (const name of Object.keys(placeholders.names)) {
    if (!used.has(name)) throw validationError('Expression attribute name is unused');
  }
  for (const name of Object.keys(placeholders.values)) {
    if (!used.has(name)) throw validationError('Expression attribute value is unused');
  }
}

/** Parse a condition or filter, check every placeholder is used, and return its evaluator. */
export function compileCondition(
  source: string,
  placeholders: Placeholders,
): (item: Item | undefined) => boolean {
  const parser = new Parser(tokenize(source), placeholders);
  const tree = parser.parseCondition();
  if (!parser.done()) throw validationError('Unexpected trailing text in expression');
  assertAllUsed(placeholders, parser.used);
  return (item) => evaluate(tree, item ?? {}, placeholders);
}

/** Parse an update and return a function that applies it to a copy of an item. */
export function compileUpdate(source: string, placeholders: Placeholders): (item: Item) => Item {
  const parser = new Parser(tokenize(source), placeholders);
  const actions = parser.parseUpdate();
  assertAllUsed(placeholders, parser.used);
  return (item) => {
    const next: Item = { ...item };
    for (const step of actions) {
      if (step.action === 'REMOVE') {
        delete next[step.name];
      } else if (step.action === 'SET') {
        next[step.name] = step.value;
      } else {
        const current = next[step.name];
        const amount = step.value;
        if (typeof amount !== 'number') throw validationError('ADD needs a number');
        if (current !== undefined && typeof current !== 'number') {
          throw validationError('ADD target is not a number');
        }
        next[step.name] = (typeof current === 'number' ? current : 0) + amount;
      }
    }
    return next;
  };
}
