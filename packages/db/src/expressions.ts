// DynamoDB expression builders. Every attribute name goes through a #placeholder and every value
// through a :placeholder, so no attribute name or value is ever concatenated into an expression
// as raw text. Value placeholders come from one process-wide counter, so expressions built
// separately can be combined without collisions.

export interface Expression {
  readonly expression: string;
  readonly names: Readonly<Record<string, string>>;
  readonly values: Readonly<Record<string, unknown>>;
}

const ATTRIBUTE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
let valueSequence = 0;

function namePlaceholder(attribute: string): string {
  if (!ATTRIBUTE.test(attribute)) {
    throw new Error('Attribute name is not an allowed identifier');
  }
  return `#${attribute}`;
}

function valuePlaceholder(value: unknown): { name: string; values: Record<string, unknown> } {
  if (value === undefined) throw new Error('An expression value cannot be undefined');
  valueSequence += 1;
  return { name: `:v${valueSequence}`, values: { [`:v${valueSequence}`]: value } };
}

function single(
  expression: string,
  names: Record<string, string>,
  values: Record<string, unknown> = {},
): Expression {
  return { expression, names, values };
}

function combine(parts: readonly Expression[], operator: 'AND' | 'OR'): Expression {
  if (parts.length === 0) throw new Error('An expression needs at least one part');
  return {
    expression: parts.map((part) => `(${part.expression})`).join(` ${operator} `),
    names: Object.assign({}, ...parts.map((part) => part.names)),
    values: Object.assign({}, ...parts.map((part) => part.values)),
  };
}

export type Comparator = '=' | '<>' | '<' | '<=' | '>' | '>=';

export const expr = {
  attributeExists(attribute: string): Expression {
    const ph = namePlaceholder(attribute);
    return single(`attribute_exists(${ph})`, { [ph]: attribute });
  },

  attributeNotExists(attribute: string): Expression {
    const ph = namePlaceholder(attribute);
    return single(`attribute_not_exists(${ph})`, { [ph]: attribute });
  },

  compare(attribute: string, op: Comparator, value: unknown): Expression {
    const ph = namePlaceholder(attribute);
    const val = valuePlaceholder(value);
    return single(`${ph} ${op} ${val.name}`, { [ph]: attribute }, val.values);
  },

  beginsWith(attribute: string, prefix: string): Expression {
    const ph = namePlaceholder(attribute);
    const val = valuePlaceholder(prefix);
    return single(`begins_with(${ph}, ${val.name})`, { [ph]: attribute }, val.values);
  },

  and(...parts: Expression[]): Expression {
    return combine(parts, 'AND');
  },

  or(...parts: Expression[]): Expression {
    return combine(parts, 'OR');
  },

  /**
   * A SET / ADD / REMOVE update. `set` writes plain values, `add` adds to numbers (creating them
   * when absent), `remove` deletes attributes. Empty groups are omitted.
   */
  update(changes: {
    set?: Record<string, unknown>;
    add?: Record<string, number>;
    remove?: readonly string[];
  }): Expression {
    const clauses: string[] = [];
    const names: Record<string, string> = {};
    const values: Record<string, unknown> = {};
    const setEntries = Object.entries(changes.set ?? {});
    if (setEntries.length > 0) {
      const parts = setEntries.map(([attribute, value]) => {
        const ph = namePlaceholder(attribute);
        const val = valuePlaceholder(value);
        names[ph] = attribute;
        Object.assign(values, val.values);
        return `${ph} = ${val.name}`;
      });
      clauses.push(`SET ${parts.join(', ')}`);
    }
    const addEntries = Object.entries(changes.add ?? {});
    if (addEntries.length > 0) {
      const parts = addEntries.map(([attribute, amount]) => {
        const ph = namePlaceholder(attribute);
        const val = valuePlaceholder(amount);
        names[ph] = attribute;
        Object.assign(values, val.values);
        return `${ph} ${val.name}`;
      });
      clauses.push(`ADD ${parts.join(', ')}`);
    }
    const removeList = changes.remove ?? [];
    if (removeList.length > 0) {
      const parts = removeList.map((attribute) => {
        const ph = namePlaceholder(attribute);
        names[ph] = attribute;
        return ph;
      });
      clauses.push(`REMOVE ${parts.join(', ')}`);
    }
    if (clauses.length === 0) throw new Error('An update needs at least one change');
    return single(clauses.join(' '), names, values);
  },
};
