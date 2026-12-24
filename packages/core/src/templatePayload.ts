// Template message components for one send. Port of build_components in
// legacy-python/app/services/outbound.py: text header and body parameters (positional or named),
// image headers from an https link or a media id, quick reply payloads and URL button suffixes.
//
// Errors carry a code only. A parameter value never appears in an error, a message or a log.

export type TemplateParamErrorCode =
  | 'NO_BODY'
  | 'PARAM_COUNT'
  | 'PARAM_NAMES'
  | 'PARAM_MIXED'
  | 'PARAM_POSITIONAL'
  | 'PARAM_EMPTY'
  | 'PARAM_TYPE'
  | 'PARAM_UNEXPECTED'
  | 'HEADER_FORMAT'
  | 'HEADER_IMAGE'
  | 'BUTTON_SUFFIX'
  | 'BUTTON_TYPE';

export class TemplateParamError extends Error {
  readonly code: TemplateParamErrorCode;

  constructor(code: TemplateParamErrorCode) {
    super(`Template parameters rejected: ${code}`);
    this.name = 'TemplateParamError';
    this.code = code;
  }
}

export interface TemplateButtonSpec {
  readonly type: string;
  readonly text?: string;
  readonly url?: string;
}

export interface TemplateComponentSpec {
  readonly type: string;
  readonly format?: string;
  readonly text?: string;
  readonly buttons?: readonly TemplateButtonSpec[];
}

/** The parts of a stored template that the payload builder reads. */
export interface PayloadTemplate {
  readonly components: readonly TemplateComponentSpec[];
}

/**
 * Parameters for one send. `header` and `body` are a list (positional), an object (named), or a
 * single value. `header` may also be `{link}` or `{id}` for an image header. `buttons` is a list
 * or an object keyed by button index.
 */
export interface TemplateParams {
  readonly header?: unknown;
  readonly body?: unknown;
  readonly buttons?: unknown;
}

export type SendComponent = Record<string, unknown>;

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
const NEWLINES = /[\r\n\t]+/g;
const WIDE_SPACES = / {4,}/g;

/** Placeholder names in a text, unique and in order: "{{1}}" gives "1", "{{first}}" gives "first". */
export function extractPlaceholders(text: string | undefined): string[] {
  const seen: string[] = [];
  for (const match of (text ?? '').matchAll(PLACEHOLDER)) {
    const name = match[1];
    if (name !== undefined && !seen.includes(name)) seen.push(name);
  }
  return seen;
}

function isPresent(spec: unknown): boolean {
  if (spec === undefined || spec === null || spec === false) return false;
  if (typeof spec === 'string') return spec.length > 0;
  if (Array.isArray(spec)) return spec.length > 0;
  if (typeof spec === 'object') return Object.keys(spec).length > 0;
  return true;
}

/** Positional names must be 1..n, named ones must not mix with positional. */
function orderedNames(names: readonly string[]): { ordered: string[]; named: boolean } {
  const numeric = names.filter((name) => /^\d+$/.test(name));
  if (numeric.length === names.length) {
    const ordered = [...names].sort((a, b) => Number(a) - Number(b));
    ordered.forEach((name, index) => {
      if (Number(name) !== index + 1) throw new TemplateParamError('PARAM_POSITIONAL');
    });
    return { ordered, named: false };
  }
  if (numeric.length > 0) throw new TemplateParamError('PARAM_MIXED');
  return { ordered: [...names], named: true };
}

/** Meta rejects newlines, tabs and runs of four or more spaces inside a parameter. */
function clean(value: unknown): string {
  const raw = value === undefined || value === null ? '' : String(value);
  const text = raw.replace(NEWLINES, ' ').replace(WIDE_SPACES, '   ').trim();
  if (text === '') throw new TemplateParamError('PARAM_EMPTY');
  return text;
}

/** Values in placeholder order. A dict must name exactly the placeholders. */
function align(spec: unknown, ordered: readonly string[]): unknown[] {
  if (!isPresent(spec)) {
    if (ordered.length === 0) return [];
    throw new TemplateParamError('PARAM_COUNT');
  }
  if (typeof spec === 'string' || typeof spec === 'number') return [spec];
  if (Array.isArray(spec)) {
    if (spec.length !== ordered.length) throw new TemplateParamError('PARAM_COUNT');
    return [...spec];
  }
  if (typeof spec === 'object') {
    const provided = spec as Record<string, unknown>;
    const keys = Object.keys(provided);
    if (keys.length !== ordered.length || !ordered.every((name) => keys.includes(name))) {
      throw new TemplateParamError('PARAM_NAMES');
    }
    return ordered.map((name) => provided[name]);
  }
  throw new TemplateParamError('PARAM_TYPE');
}

function textParameters(spec: unknown, names: readonly string[]): SendComponent[] {
  const { ordered, named } = orderedNames(names);
  const values = align(spec, ordered);
  return ordered.map((name, index) => {
    const parameter: SendComponent = { type: 'text' };
    if (named) parameter['parameter_name'] = name;
    parameter['text'] = clean(values[index]);
    return parameter;
  });
}

function imageParameter(spec: unknown): SendComponent {
  const value = typeof spec === 'string' ? { link: spec } : spec;
  if (typeof value !== 'object' || value === null) throw new TemplateParamError('HEADER_IMAGE');
  const fields = value as { link?: unknown; id?: unknown };
  const hasLink = typeof fields.link === 'string' && fields.link.trim() !== '';
  const hasId = typeof fields.id === 'string' || typeof fields.id === 'number';
  if (hasLink === hasId) throw new TemplateParamError('HEADER_IMAGE');
  if (hasLink) {
    const link = String(fields.link).trim();
    let protocol = '';
    try {
      protocol = new URL(link).protocol;
    } catch {
      throw new TemplateParamError('HEADER_IMAGE');
    }
    if (protocol !== 'https:') throw new TemplateParamError('HEADER_IMAGE');
    return { type: 'image', image: { link } };
  }
  return { type: 'image', image: { id: String(fields.id).trim() } };
}

function buttonValue(buttons: unknown, index: number): unknown {
  if (Array.isArray(buttons)) return index < buttons.length ? buttons[index] : undefined;
  if (typeof buttons === 'object' && buttons !== null) {
    const record = buttons as Record<string, unknown>;
    if (String(index) in record) return record[String(index)];
  }
  return undefined;
}

function componentOf(template: PayloadTemplate, kind: string): TemplateComponentSpec | undefined {
  return template.components.find((component) => component.type.toUpperCase() === kind);
}

function headerComponent(template: PayloadTemplate, params: TemplateParams): SendComponent | null {
  const header = componentOf(template, 'HEADER');
  if (!header) return null;
  const format = (header.format ?? 'TEXT').toUpperCase();
  if (format === 'TEXT') {
    const names = extractPlaceholders(header.text);
    if (names.length === 0) {
      if (isPresent(params.header)) throw new TemplateParamError('PARAM_UNEXPECTED');
      return null;
    }
    return { type: 'header', parameters: textParameters(params.header, names) };
  }
  if (format === 'IMAGE') {
    return { type: 'header', parameters: [imageParameter(params.header)] };
  }
  throw new TemplateParamError('HEADER_FORMAT');
}

function bodyComponent(template: PayloadTemplate, params: TemplateParams): SendComponent | null {
  const body = componentOf(template, 'BODY');
  if (!body) throw new TemplateParamError('NO_BODY');
  const names = extractPlaceholders(body.text);
  if (names.length === 0) {
    if (isPresent(params.body)) throw new TemplateParamError('PARAM_UNEXPECTED');
    return null;
  }
  return { type: 'body', parameters: textParameters(params.body, names) };
}

function buttonComponents(template: PayloadTemplate, params: TemplateParams): SendComponent[] {
  const group = componentOf(template, 'BUTTONS');
  const components: SendComponent[] = [];
  (group?.buttons ?? []).forEach((button, index) => {
    const kind = button.type.toUpperCase();
    const value = buttonValue(params.buttons, index);
    if (kind === 'URL') {
      if (extractPlaceholders(button.url).length === 0) return;
      if (value === undefined || value === null) throw new TemplateParamError('BUTTON_SUFFIX');
      components.push({
        type: 'button',
        sub_type: 'url',
        index: String(index),
        parameters: [{ type: 'text', text: clean(value) }],
      });
      return;
    }
    if (kind === 'QUICK_REPLY') {
      if (value === undefined || value === null) return;
      components.push({
        type: 'button',
        sub_type: 'quick_reply',
        index: String(index),
        parameters: [{ type: 'payload', payload: clean(value) }],
      });
      return;
    }
    if (kind !== 'PHONE_NUMBER') throw new TemplateParamError('BUTTON_TYPE');
  });
  return components;
}

/**
 * The `components` list for a template send. Throws TemplateParamError (code only) when the
 * template or the parameters do not fit. Pure: no I/O.
 */
export function buildComponents(
  template: PayloadTemplate,
  params: TemplateParams = {},
): SendComponent[] {
  const header = headerComponent(template, params);
  const body = bodyComponent(template, params);
  const parts: SendComponent[] = [];
  if (header) parts.push(header);
  if (body) parts.push(body);
  return [...parts, ...buttonComponents(template, params)];
}
