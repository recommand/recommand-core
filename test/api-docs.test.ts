import { describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { describeRoute, generateSpecs } from 'hono-openapi';
import z from 'zod';
import { createSchema } from 'zod-openapi';
import { booleanQuerySchema, describeErrorResponse, describeSuccessResponse, openEnum } from '../lib/api-docs';

describe('booleanQuerySchema', () => {
  test('reads `true` and `false` as the booleans they spell', () => {
    expect(booleanQuerySchema.parse('true')).toBe(true);
    expect(booleanQuerySchema.parse('false')).toBe(false);
  });

  test('rejects any other text', () => {
    ['', '1', 'TRUE', 'yes'].forEach((value) => {
      expect(booleanQuerySchema.safeParse(value).success).toBe(false);
    });
  });

  test('is declared a boolean in the OpenAPI document', () => {
    expect(createSchema(booleanQuerySchema, { schemaType: 'input' }).schema).toEqual({
      type: 'boolean',
    });
  });
});

describe('openEnum', () => {
  const kind = z.enum(['cat', 'dog']).openapi({ ref: 'Kind' });

  test('publishes the enum beside any other string, as generators read an open enum', () => {
    const { components, schema } = createSchema(z.object({ kind: openEnum(kind) }));

    expect(schema).toEqual({
      properties: { kind: { anyOf: [{ $ref: '#/components/schemas/Kind' }, { type: 'string' }] } },
      required: ['kind'],
      type: 'object',
    });
    expect(components?.Kind).toEqual({ enum: ['cat', 'dog'], type: 'string' });
  });

  test('keeps the enum closed where it is used without it', () => {
    expect(createSchema(z.object({ kind }), { schemaType: 'input' }).schema).toEqual({
      properties: { kind: { $ref: '#/components/schemas/Kind' } },
      required: ['kind'],
      type: 'object',
    });
  });
});

describe('describeSuccessResponse', () => {
  test("describes the response body with the body schema's description", async () => {
    const app = new Hono().get(
      '/',
      describeRoute({
        responses: describeSuccessResponse(
          'The note',
          z.object({ title: z.string() }).openapi({ description: 'A note and its title.' }),
        ),
      }),
      (c) => c.json({ success: true, title: 'Groceries' }),
    );

    const document = await generateSpecs(app);

    expect(document.paths['/']?.get?.responses?.[200]).toMatchObject({
      content: { 'application/json': { schema: { description: 'A note and its title.' } } },
    });
  });
});

describe('describeErrorResponse', () => {
  test("names the response body as a component with the body schema's `ref`", async () => {
    const app = new Hono().get(
      '/',
      describeRoute({
        responses: describeErrorResponse(
          404,
          'No such note',
          z.object({ noteId: z.string() }).openapi({ ref: 'NoteNotFoundResponse' }),
        ),
      }),
      (c) => c.json({ errors: {}, noteId: 'note_1', success: false }, 404),
    );

    const document = await generateSpecs(app);

    expect(document.paths['/']?.get?.responses?.[404]).toMatchObject({
      content: {
        'application/json': { schema: { $ref: '#/components/schemas/NoteNotFoundResponse' } },
      },
    });
    expect(document.components?.schemas?.NoteNotFoundResponse).toMatchObject({
      properties: { noteId: { type: 'string' } },
    });
  });
});
