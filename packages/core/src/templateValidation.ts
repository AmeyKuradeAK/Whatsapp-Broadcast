// biome-ignore-all lint/complexity/useLiteralKeys: the input is untyped Graph JSON; TypeScript's noPropertyAccessFromIndexSignature rejects dot access on it.
// Message template validation, a port of the rules in legacy-python/app/services/templates.py
// (lines 29 to 255). Pure: no I/O, no clock. A spec that Meta would refuse is rejected here, so a
// bad spec never reaches Meta.
//
// Input uses Meta's component shape. Output is the body for POST /{waba}/message_templates.
// Errors carry a code only, never the user's text, so they are safe to log and to return.
//
// Supported in v1: BODY; HEADER with TEXT format only (image headers need an upload, not built);
// BUTTONS with QUICK_REPLY or URL buttons; categories MARKETING and UTILITY.

import { err, ok, type Result } from './result.ts';

export const TEMPLATE_CATEGORIES = ['MARKETING', 'UTILITY'] as const;
export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];
export type ParameterFormat = 'POSITIONAL' | 'NAMED';

export const TEMPLATE_ERROR_CODES = [
  'SPEC_NOT_OBJECT',
  'NAME_INVALID',
  'LANGUAGE_INVALID',
  'CATEGORY_UNSUPPORTED',
  'COMPONENTS_MISSING',
  'COMPONENT_UNSUPPORTED',
  'COMPONENT_DUPLICATE',
  'BODY_MISSING',
  'BODY_TEXT_INVALID',
  'BODY_TOO_LONG',
  'HEADER_FORMAT_UNSUPPORTED',
  'HEADER_TEXT_INVALID',
  'HEADER_TOO_LONG',
  'HEADER_VARIABLES_TOO_MANY',
  'PLACEHOLDER_FORMAT_INVALID',
  'PLACEHOLDER_ORDER_INVALID',
  'PARAMETER_FORMAT_MISMATCH',
  'EXAMPLE_REQUIRED',
  'EXAMPLE_INVALID',
  'BUTTONS_INVALID',
  'BUTTONS_TOO_MANY',
  'BUTTON_TYPE_UNSUPPORTED',
  'BUTTON_TEXT_INVALID',
  'BUTTON_TEXT_TOO_LONG',
  'URL_INVALID',
  'URL_TOO_LONG',
  'URL_VARIABLE_INVALID',
  'URL_EXAMPLE_REQUIRED',
] as const;
export type TemplateErrorCode = (typeof TEMPLATE_ERROR_CODES)[number];

export interface TemplateError {
  readonly code: TemplateErrorCode;
}

export interface BuiltTemplate {
  readonly name: string;
  readonly language: string;
  readonly category: TemplateCategory;
  readonly parameterFormat: ParameterFormat;
  /** Components in Meta's request shape, ready for POST /{waba}/message_templates. */
  readonly components: Record<string, unknown>[];
}

const NAME_RE = /^[a-z0-9_]{1,512}$/;
const LANGUAGE_RE = /^[a-z]{2,3}(_[A-Za-z]{2,4})?$/;
const PLACEHOLDER_RE = /\{\{\s*([^{}]*?)\s*\}\}/g;
const POSITIONAL_NAME_RE = /^[0-9]+$/;
const NAMED_NAME_RE = /^[a-z][a-z0-9_]*$/;
const MAX_BODY = 1024;
const MAX_HEADER_TEXT = 60;
const MAX_BUTTON_TEXT = 25;
const MAX_BUTTONS = 10;
const MAX_URL = 2000;
const DEFAULT_LANGUAGE = 'en_US';

type Json = Record<string, unknown>;

class Invalid extends Error {
  readonly code: TemplateErrorCode;

  constructor(code: TemplateErrorCode) {
    super(code);
    this.code = code;
  }
}

function fail(code: TemplateErrorCode): never {
  throw new Invalid(code);
}

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Webhooks say `en-US`, the API says `en_US`. Stored and sent with the underscore. */
export function normalizeLanguage(code: string): string {
  return code.trim().replace(/-/g, '_');
}

/** Placeholder names in `text`, in order of first appearance. */
export function extractVariables(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(PLACEHOLDER_RE)) {
    const name = match[1] ?? '';
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

function parameterFormatOf(names: readonly string[]): ParameterFormat {
  if (names.length === 0) return 'POSITIONAL';
  if (names.every((name) => POSITIONAL_NAME_RE.test(name))) {
    names.forEach((name, index) => {
      if (name !== String(index + 1)) fail('PLACEHOLDER_ORDER_INVALID');
    });
    return 'POSITIONAL';
  }
  if (names.every((name) => NAMED_NAME_RE.test(name))) return 'NAMED';
  return fail('PLACEHOLDER_FORMAT_INVALID');
}

function textOf(value: unknown, max: number, code: TemplateErrorCode, tooLong: TemplateErrorCode) {
  if (typeof value !== 'string' || value.trim() === '') fail(code);
  if (value.length > max) fail(tooLong);
  return value;
}

/** Meta-format examples for `names`, validated. Positional values come as a list, named as a list of {param_name, example}. */
function examplesFor(
  example: unknown,
  names: readonly string[],
  format: ParameterFormat,
  key: 'body_text' | 'header_text',
): Json {
  if (!isObject(example)) fail('EXAMPLE_REQUIRED');
  if (format === 'POSITIONAL') {
    const raw = example[key];
    const values = key === 'body_text' && Array.isArray(raw) ? raw[0] : raw;
    if (
      !Array.isArray(values) ||
      values.length !== names.length ||
      !values.every((v) => typeof v === 'string' && v.trim() !== '')
    ) {
      fail('EXAMPLE_INVALID');
    }
    return key === 'body_text' ? { body_text: [values] } : { header_text: values };
  }
  const namedKey = `${key}_named_params`;
  const rows = example[namedKey];
  const given = new Map<string, string>();
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (
        isObject(row) &&
        typeof row['param_name'] === 'string' &&
        typeof row['example'] === 'string' &&
        row['example'].trim() !== ''
      ) {
        given.set(row['param_name'], row['example']);
      }
    }
  }
  if (given.size !== names.length || !names.every((name) => given.has(name))) {
    fail('EXAMPLE_REQUIRED');
  }
  return { [namedKey]: names.map((name) => ({ param_name: name, example: given.get(name) })) };
}

function buildBody(component: Json): { body: Json; names: string[] } {
  const text = textOf(component['text'], MAX_BODY, 'BODY_TEXT_INVALID', 'BODY_TOO_LONG');
  const names = extractVariables(text);
  const body: Json = { type: 'BODY', text };
  if (names.length > 0) {
    body['example'] = examplesFor(
      component['example'],
      names,
      parameterFormatOf(names),
      'body_text',
    );
  }
  return { body, names };
}

function buildHeader(component: Json): { header: Json; names: string[] } {
  if (String(component['format'] ?? '').toUpperCase() !== 'TEXT') {
    fail('HEADER_FORMAT_UNSUPPORTED');
  }
  const text = textOf(component['text'], MAX_HEADER_TEXT, 'HEADER_TEXT_INVALID', 'HEADER_TOO_LONG');
  const names = extractVariables(text);
  if (names.length > 1) fail('HEADER_VARIABLES_TOO_MANY');
  const header: Json = { type: 'HEADER', format: 'TEXT', text };
  if (names.length > 0) {
    header['example'] = examplesFor(
      component['example'],
      names,
      parameterFormatOf(names),
      'header_text',
    );
  }
  return { header, names };
}

function buildUrlButton(button: Json): Json {
  const url = textOf(button['url'], MAX_URL, 'URL_INVALID', 'URL_TOO_LONG');
  if (!url.startsWith('https://')) fail('URL_INVALID');
  const names = extractVariables(url);
  if (names.length === 0) return { url };
  if (names.length !== 1 || names[0] !== '1' || !url.endsWith('{{1}}')) {
    fail('URL_VARIABLE_INVALID');
  }
  const example = button['example'];
  if (
    !Array.isArray(example) ||
    example.length !== 1 ||
    typeof example[0] !== 'string' ||
    !example[0].startsWith('https://')
  ) {
    fail('URL_EXAMPLE_REQUIRED');
  }
  return { url, example: [example[0]] };
}

function buildButtons(component: Json): Json {
  const buttons = component['buttons'];
  if (!Array.isArray(buttons) || buttons.length === 0) fail('BUTTONS_INVALID');
  if (buttons.length > MAX_BUTTONS) fail('BUTTONS_TOO_MANY');
  const built = buttons.map((button): Json => {
    if (!isObject(button)) fail('BUTTON_TYPE_UNSUPPORTED');
    const type = String(button['type'] ?? '').toUpperCase();
    if (type !== 'QUICK_REPLY' && type !== 'URL') fail('BUTTON_TYPE_UNSUPPORTED');
    const text = textOf(
      button['text'],
      MAX_BUTTON_TEXT,
      'BUTTON_TEXT_INVALID',
      'BUTTON_TEXT_TOO_LONG',
    );
    const entry: Json = { type, text };
    return type === 'URL' ? { ...entry, ...buildUrlButton(button) } : entry;
  });
  return { type: 'BUTTONS', buttons: built };
}

/**
 * Validates a template spec and returns the Meta request body. Never throws. The error code says
 * which rule failed, and it never contains the user's text.
 */
export function validateTemplateSpec(
  spec: unknown,
  options: { defaultLanguage?: string } = {},
): Result<BuiltTemplate, TemplateError> {
  try {
    return ok(build(spec, options.defaultLanguage ?? DEFAULT_LANGUAGE));
  } catch (error) {
    if (error instanceof Invalid) return err({ code: error.code });
    throw error;
  }
}

function build(spec: unknown, defaultLanguage: string): BuiltTemplate {
  if (!isObject(spec)) fail('SPEC_NOT_OBJECT');
  const name = spec['name'];
  if (typeof name !== 'string' || !NAME_RE.test(name)) fail('NAME_INVALID');
  const language = normalizeLanguage(
    typeof spec['language'] === 'string' && spec['language'] !== ''
      ? spec['language']
      : defaultLanguage,
  );
  if (!LANGUAGE_RE.test(language)) fail('LANGUAGE_INVALID');
  const category = String(spec['category'] ?? '').toUpperCase();
  if (category === 'AUTHENTICATION') fail('CATEGORY_UNSUPPORTED');
  if (!(TEMPLATE_CATEGORIES as readonly string[]).includes(category)) fail('CATEGORY_UNSUPPORTED');

  const components = spec['components'];
  if (!Array.isArray(components) || components.length === 0) fail('COMPONENTS_MISSING');
  const byType = new Map<string, Json>();
  for (const component of components) {
    const type = isObject(component) ? String(component['type'] ?? '').toUpperCase() : '';
    if (type !== 'BODY' && type !== 'HEADER' && type !== 'BUTTONS') fail('COMPONENT_UNSUPPORTED');
    if (byType.has(type)) fail('COMPONENT_DUPLICATE');
    byType.set(type, component as Json);
  }
  const bodyComponent = byType.get('BODY');
  if (!bodyComponent) fail('BODY_MISSING');

  const built: Json[] = [];
  const styles: ParameterFormat[] = [];
  const headerComponent = byType.get('HEADER');
  if (headerComponent) {
    const header = buildHeader(headerComponent);
    built.push(header.header);
    if (header.names.length > 0) styles.push(parameterFormatOf(header.names));
  }
  const body = buildBody(bodyComponent);
  built.push(body.body);
  if (body.names.length > 0) styles.push(parameterFormatOf(body.names));
  const buttons = byType.get('BUTTONS');
  if (buttons) built.push(buildButtons(buttons));

  const format: ParameterFormat = styles[0] ?? 'POSITIONAL';
  if (styles.some((style) => style !== format)) fail('PARAMETER_FORMAT_MISMATCH');
  if (spec['parameter_format'] !== undefined && spec['parameter_format'] !== null) {
    if (String(spec['parameter_format']).toUpperCase() !== format)
      fail('PARAMETER_FORMAT_MISMATCH');
  }
  return {
    name,
    language,
    category: category as TemplateCategory,
    parameterFormat: format,
    components: built,
  };
}
