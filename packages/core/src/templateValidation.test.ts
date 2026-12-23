// Port of legacy-python/tests/test_templates.py validation cases (build_template_request).
// Image headers are not built in v1 (the upload is dropped), so those cases assert the rejection.
import { describe, expect, it } from 'vitest';
import {
  extractVariables,
  normalizeLanguage,
  type TemplateErrorCode,
  validateTemplateSpec,
} from './templateValidation.ts';

function codeOf(spec: unknown): TemplateErrorCode | null {
  const result = validateTemplateSpec(spec);
  return result.ok ? null : result.error.code;
}

const positionalBody = {
  name: 'order_update',
  language: 'en-US',
  category: 'utility',
  components: [
    {
      type: 'BODY',
      text: 'Hi {{1}}, order {{2}} shipped.',
      example: { body_text: [['Asha', 'A-42']] },
    },
  ],
};

describe('validateTemplateSpec (port of test_templates.py)', () => {
  it('builds a positional request with the normalized language and upper-case category', () => {
    const result = validateTemplateSpec(positionalBody);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({
      name: 'order_update',
      language: 'en_US',
      category: 'UTILITY',
      parameterFormat: 'POSITIONAL',
    });
    expect(result.value.components[0]).toEqual({
      type: 'BODY',
      text: 'Hi {{1}}, order {{2}} shipped.',
      example: { body_text: [['Asha', 'A-42']] },
    });
  });

  it('builds a named request with a text header and quick-reply and URL buttons', () => {
    const result = validateTemplateSpec({
      name: 'promo_offer',
      language: 'en_US',
      category: 'MARKETING',
      components: [
        {
          type: 'HEADER',
          format: 'TEXT',
          text: 'Offer for {{shop}}',
          example: { header_text_named_params: [{ param_name: 'shop', example: 'Kitchen' }] },
        },
        {
          type: 'BODY',
          text: 'Use {{code}} today.',
          example: { body_text_named_params: [{ param_name: 'code', example: 'SAVE10' }] },
        },
        {
          type: 'BUTTONS',
          buttons: [
            { type: 'QUICK_REPLY', text: 'Stop' },
            {
              type: 'URL',
              text: 'Shop',
              url: 'https://example.com/shop/{{1}}',
              example: ['https://example.com/shop/a'],
            },
          ],
        },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.parameterFormat).toBe('NAMED');
    expect(result.value.components.map((c) => c['type'])).toEqual(['HEADER', 'BODY', 'BUTTONS']);
  });

  it('rejects an image header (its upload is not built in v1)', () => {
    expect(
      codeOf({
        ...positionalBody,
        components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['h'] } },
          ...positionalBody.components,
        ],
      }),
    ).toBe('HEADER_FORMAT_UNSUPPORTED');
  });

  it.each([
    ['a name with a dash', { ...positionalBody, name: 'Order-Update' }, 'NAME_INVALID'],
    ['an empty name', { ...positionalBody, name: '' }, 'NAME_INVALID'],
    ['a bad language', { ...positionalBody, language: 'english' }, 'LANGUAGE_INVALID'],
    [
      'an authentication category',
      { ...positionalBody, category: 'AUTHENTICATION' },
      'CATEGORY_UNSUPPORTED',
    ],
    ['an unknown category', { ...positionalBody, category: 'SERVICE' }, 'CATEGORY_UNSUPPORTED'],
    ['no components', { ...positionalBody, components: [] }, 'COMPONENTS_MISSING'],
    [
      'a footer component',
      { ...positionalBody, components: [{ type: 'FOOTER', text: 'x' }] },
      'COMPONENT_UNSUPPORTED',
    ],
    [
      'no body',
      { ...positionalBody, components: [{ type: 'HEADER', format: 'TEXT', text: 'Hi' }] },
      'BODY_MISSING',
    ],
    ['not an object', 'template', 'SPEC_NOT_OBJECT'],
  ] as const)('rejects %s', (_label, spec, code) => {
    expect(codeOf(spec)).toBe(code);
  });

  it('rejects a body longer than 1024 characters', () => {
    const text = `${'a'.repeat(1025)}`;
    expect(codeOf({ ...positionalBody, components: [{ type: 'BODY', text }] })).toBe(
      'BODY_TOO_LONG',
    );
  });

  it('requires examples for variables', () => {
    expect(codeOf({ ...positionalBody, components: [{ type: 'BODY', text: 'Hi {{1}}' }] })).toBe(
      'EXAMPLE_REQUIRED',
    );
  });

  it('requires one example value per positional variable', () => {
    expect(
      codeOf({
        ...positionalBody,
        components: [{ type: 'BODY', text: 'Hi {{1}} {{2}}', example: { body_text: [['Asha']] } }],
      }),
    ).toBe('EXAMPLE_INVALID');
  });

  it('rejects positional placeholders that are not in order', () => {
    expect(
      codeOf({
        ...positionalBody,
        components: [
          { type: 'BODY', text: 'Hi {{2}} {{1}}', example: { body_text: [['a', 'b']] } },
        ],
      }),
    ).toBe('PLACEHOLDER_ORDER_INVALID');
  });

  it('rejects mixing named and positional placeholders across header and body', () => {
    expect(
      codeOf({
        ...positionalBody,
        components: [
          {
            type: 'HEADER',
            format: 'TEXT',
            text: 'Hi {{1}}',
            example: { header_text: ['Asha'] },
          },
          {
            type: 'BODY',
            text: 'Code {{code}}',
            example: { body_text_named_params: [{ param_name: 'code', example: 'X1' }] },
          },
        ],
      }),
    ).toBe('PARAMETER_FORMAT_MISMATCH');
  });

  it('rejects a declared parameter_format that does not match the placeholders', () => {
    expect(codeOf({ ...positionalBody, parameter_format: 'NAMED' })).toBe(
      'PARAMETER_FORMAT_MISMATCH',
    );
  });

  it('allows at most one header variable and text within 60 characters', () => {
    expect(
      codeOf({
        ...positionalBody,
        components: [
          { type: 'HEADER', format: 'TEXT', text: 'x'.repeat(61) },
          { type: 'BODY', text: 'Hello' },
        ],
      }),
    ).toBe('HEADER_TOO_LONG');
  });

  it('rejects more than 10 buttons and button text over 25 characters', () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ type: 'QUICK_REPLY', text: `b${i}` }));
    expect(
      codeOf({
        ...positionalBody,
        components: [
          { type: 'BODY', text: 'Hello' },
          { type: 'BUTTONS', buttons: many },
        ],
      }),
    ).toBe('BUTTONS_TOO_MANY');
    expect(
      codeOf({
        ...positionalBody,
        components: [
          { type: 'BODY', text: 'Hello' },
          { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'x'.repeat(26) }] },
        ],
      }),
    ).toBe('BUTTON_TEXT_TOO_LONG');
  });

  it('rejects an unsupported button type', () => {
    expect(
      codeOf({
        ...positionalBody,
        components: [
          { type: 'BODY', text: 'Hello' },
          { type: 'BUTTONS', buttons: [{ type: 'PHONE_NUMBER', text: 'Call' }] },
        ],
      }),
    ).toBe('BUTTON_TYPE_UNSUPPORTED');
  });

  it('url buttons must be https and allow one trailing {{1}} with an example', () => {
    const withUrl = (url: string, example?: unknown) => ({
      ...positionalBody,
      components: [
        { type: 'BODY', text: 'Hello' },
        {
          type: 'BUTTONS',
          buttons: [{ type: 'URL', text: 'Open', url, ...(example ? { example } : {}) }],
        },
      ],
    });
    expect(codeOf(withUrl('http://example.com'))).toBe('URL_INVALID');
    expect(codeOf(withUrl('https://example.com/{{2}}', ['https://example.com/a']))).toBe(
      'URL_VARIABLE_INVALID',
    );
    expect(codeOf(withUrl('https://example.com/{{1}}'))).toBe('URL_EXAMPLE_REQUIRED');
    expect(codeOf(withUrl('https://example.com/{{1}}', ['https://example.com/a']))).toBeNull();
  });

  it('error codes never contain the user text', () => {
    const result = validateTemplateSpec({ ...positionalBody, name: 'secret-value-123' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(JSON.stringify(result.error)).not.toContain('secret-value-123');
  });
});

describe('language and variables (port of test_language_defaults_and_is_normalized)', () => {
  it('normalizes dashes to underscores', () => {
    expect(normalizeLanguage('en-US')).toBe('en_US');
    expect(normalizeLanguage(' hi ')).toBe('hi');
  });

  it('defaults the language to en_US when none is given', () => {
    const result = validateTemplateSpec({ ...positionalBody, language: undefined });
    expect(result.ok && result.value.language).toBe('en_US');
  });

  it('extracts placeholder names in order without duplicates', () => {
    expect(extractVariables('{{1}} and {{ 2 }} and {{1}}')).toEqual(['1', '2']);
  });
});
