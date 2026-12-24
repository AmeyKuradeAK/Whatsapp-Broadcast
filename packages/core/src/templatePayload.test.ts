// Port of the component cases in legacy-python/tests/test_outbound_payload.py (23 cases; the
// image header cases assert the v1 rule that image headers are not sent with a media upload).
import { describe, expect, it } from 'vitest';
import {
  buildComponents,
  extractPlaceholders,
  type PayloadTemplate,
  TemplateParamError,
} from './templatePayload.ts';

const positionalBody: PayloadTemplate = {
  components: [{ type: 'BODY', text: 'Hi {{1}}, your code is {{2}}.' }],
};

function codeOf(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof TemplateParamError ? error.code : 'OTHER';
  }
}

describe('extractPlaceholders', () => {
  it('returns unique names in order, positional and named', () => {
    expect(extractPlaceholders('{{2}} then {{1}} and {{2}}')).toEqual(['2', '1']);
    expect(extractPlaceholders('{{ first_name }} {{first_name}}')).toEqual(['first_name']);
    expect(extractPlaceholders(undefined)).toEqual([]);
  });
});

describe('buildComponents: body', () => {
  it('builds positional text parameters in order', () => {
    expect(buildComponents(positionalBody, { body: ['Asha', '4821'] })).toEqual([
      {
        type: 'body',
        parameters: [
          { type: 'text', text: 'Asha' },
          { type: 'text', text: '4821' },
        ],
      },
    ]);
  });

  it('builds named parameters with parameter_name', () => {
    const template: PayloadTemplate = {
      components: [{ type: 'BODY', text: 'Hi {{first_name}}' }],
    };
    expect(buildComponents(template, { body: { first_name: 'Asha' } })).toEqual([
      {
        type: 'body',
        parameters: [{ type: 'text', parameter_name: 'first_name', text: 'Asha' }],
      },
    ]);
  });

  it('cleans newlines, tabs and wide spaces and trims', () => {
    const [body] = buildComponents(positionalBody, { body: ['a\nb\tc', '   x     y  '] }) as Array<{
      parameters: Array<{ text: string }>;
    }>;
    expect(body?.parameters.map((p) => p.text)).toEqual(['a b c', 'x   y']);
  });

  it('rejects a wrong count, wrong names, mixed or non-1..n placeholders', () => {
    expect(codeOf(() => buildComponents(positionalBody, { body: ['only one'] }))).toBe(
      'PARAM_COUNT',
    );
    expect(codeOf(() => buildComponents(positionalBody, { body: { a: 'x', b: 'y' } }))).toBe(
      'PARAM_NAMES',
    );
    const gap: PayloadTemplate = { components: [{ type: 'BODY', text: '{{1}} {{3}}' }] };
    expect(codeOf(() => buildComponents(gap, { body: ['a', 'b'] }))).toBe('PARAM_POSITIONAL');
    const mixed: PayloadTemplate = { components: [{ type: 'BODY', text: '{{1}} {{name}}' }] };
    expect(codeOf(() => buildComponents(mixed, { body: ['a', 'b'] }))).toBe('PARAM_MIXED');
  });

  it('rejects an empty parameter', () => {
    expect(codeOf(() => buildComponents(positionalBody, { body: ['  ', '1'] }))).toBe(
      'PARAM_EMPTY',
    );
  });

  it('gives no body parameters when the body has no placeholders', () => {
    const plain: PayloadTemplate = { components: [{ type: 'BODY', text: 'Thanks' }] };
    expect(buildComponents(plain, {})).toEqual([]);
    expect(codeOf(() => buildComponents(plain, { body: ['extra'] }))).toBe('PARAM_UNEXPECTED');
  });

  it('refuses a template with no body', () => {
    expect(codeOf(() => buildComponents({ components: [] }, {}))).toBe('NO_BODY');
  });
});

describe('buildComponents: header', () => {
  it('builds a text header before the body', () => {
    const template: PayloadTemplate = {
      components: [
        { type: 'HEADER', format: 'TEXT', text: 'Order {{1}}' },
        { type: 'BODY', text: 'Thanks {{1}}' },
      ],
    };
    const components = buildComponents(template, { header: ['A-7'], body: ['Asha'] });
    expect(components[0]).toEqual({
      type: 'header',
      parameters: [{ type: 'text', text: 'A-7' }],
    });
    expect(components[1]).toEqual({ type: 'body', parameters: [{ type: 'text', text: 'Asha' }] });
    expect(components).toHaveLength(2);
  });

  it('accepts an https image link and rejects http or a link with an id', () => {
    const template: PayloadTemplate = {
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Hi' },
      ],
    };
    expect(
      buildComponents(template, { header: { link: 'https://cdn.example.com/a.jpg' } })[0],
    ).toEqual({
      type: 'header',
      parameters: [{ type: 'image', image: { link: 'https://cdn.example.com/a.jpg' } }],
    });
    expect(
      codeOf(() => buildComponents(template, { header: { link: 'http://x.example/a.jpg' } })),
    ).toBe('HEADER_IMAGE');
    expect(
      codeOf(() =>
        buildComponents(template, { header: { link: 'https://x.example/a.jpg', id: '9' } }),
      ),
    ).toBe('HEADER_IMAGE');
  });

  it('refuses an unknown header format', () => {
    const template: PayloadTemplate = {
      components: [
        { type: 'HEADER', format: 'VIDEO' },
        { type: 'BODY', text: 'Hi' },
      ],
    };
    expect(codeOf(() => buildComponents(template, {}))).toBe('HEADER_FORMAT');
  });
});

describe('buildComponents: buttons', () => {
  const buttons: PayloadTemplate = {
    components: [
      { type: 'BODY', text: 'Hi' },
      {
        type: 'BUTTONS',
        buttons: [
          { type: 'URL', url: 'https://shop.example/{{1}}' },
          { type: 'QUICK_REPLY', text: 'Yes' },
          { type: 'PHONE_NUMBER', text: 'Call' },
        ],
      },
    ],
  };

  it('adds a URL suffix and a quick reply payload by index', () => {
    expect(buildComponents(buttons, { buttons: ['order-9', 'yes-payload'] })).toEqual([
      {
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: [{ type: 'text', text: 'order-9' }],
      },
      {
        type: 'button',
        sub_type: 'quick_reply',
        index: '1',
        parameters: [{ type: 'payload', payload: 'yes-payload' }],
      },
    ]);
  });

  it('needs a suffix for a URL button with a placeholder', () => {
    expect(codeOf(() => buildComponents(buttons, { buttons: [] }))).toBe('BUTTON_SUFFIX');
  });

  it('skips a quick reply with no payload and a static URL button', () => {
    const staticUrl: PayloadTemplate = {
      components: [
        { type: 'BODY', text: 'Hi' },
        {
          type: 'BUTTONS',
          buttons: [{ type: 'URL', url: 'https://shop.example' }, { type: 'QUICK_REPLY' }],
        },
      ],
    };
    expect(buildComponents(staticUrl, {})).toEqual([]);
  });

  it('refuses an unknown button type', () => {
    const odd: PayloadTemplate = {
      components: [
        { type: 'BODY', text: 'Hi' },
        { type: 'BUTTONS', buttons: [{ type: 'FLOW' }] },
      ],
    };
    expect(codeOf(() => buildComponents(odd, {}))).toBe('BUTTON_TYPE');
  });
});
