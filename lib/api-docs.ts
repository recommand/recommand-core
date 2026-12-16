import { actionFailure } from "@recommand/lib/utils";
import { zodResolver } from "@recommand/lib/zod-validator";
import z from "zod";
import "zod-openapi/extend";

/**
 * A boolean query parameter. A query string carries it as the text `true` or
 * `false`, which is how OpenAPI writes a boolean parameter, so the document
 * declares it a boolean and a generated client takes one. Any other text,
 * an empty value included, is rejected.
 */
export const booleanQuerySchema = z.preprocess(
  (value) => (value === "true" ? true : value === "false" ? false : value),
  z.boolean()
);

/** Whether a permission applies in a team or across the platform. */
export const permissionScopeSchema = z
  .enum(["global", "team"])
  .openapi({
    description: "Whether the permission applies in a team, or across the platform.",
    ref: "PermissionScope",
  });

const resourceScopeResourceType = z.string().openapi({
  description: "The id of the kind of resource this is about.",
});

/**
 * Which of a team's resources of one kind a credential reaches. It holds for the credential as a
 * whole: every permission it has about that kind of resource reaches the same ones.
 */
export const resourceScopeSchema = z
  .discriminatedUnion("access", [
    z
      .object({
        access: z.literal("all").openapi({ description: "The credential reaches every resource of this kind in the team." }),
        resourceType: resourceScopeResourceType,
      })
      .openapi({ ref: "AllResourcesScope" }),
    z
      .object({
        access: z.literal("selected").openapi({ description: "The credential reaches only the resources listed." }),
        resourceIds: z.array(z.string()).max(1000).openapi({
          description: "The ids of the resources the credential reaches. One that lists none reaches nothing of this kind.",
        }),
        resourceType: resourceScopeResourceType,
      })
      .openapi({ ref: "SelectedResourcesScope" }),
  ])
  .openapi({
    description:
      "Which of the team's resources of one kind a credential reaches: all of them, or only the ones listed. It applies to every permission of the credential that is about this kind of resource. Its other permissions are for the whole team.",
    ref: "ResourceScope",
  });

/**
 * The failure envelope for a credential that holds a permission for some resources only, when the
 * request needs it for the whole team or asks for other resources in its query or body. Not for a
 * resource the path names: that answers as one that doesn't exist, so the refusal doesn't say it does.
 */
export const outsideResourceScope = (permissionId: string) => ({
  ...actionFailure(`This credential holds the ${permissionId} permission for some resources only, and this request needs more than those.`),
  code: "outside_resource_scope" as const,
});

/**
 * An enum the API answers with and may gain values, published open: the known values or any
 * other string, so a client generated from the document takes a value added later instead of
 * failing on it. The server's own type keeps only the known values, since a plain string is
 * not assignable to the branded one.
 *
 * oagen reads an enum beside a string in an `anyOf` as open, so a value added to it is no
 * breaking change.
 * @see https://github.com/workos/oagen/blob/ce49d9b31f7345a6d310d8821bc45f116101625d/docs/cli.md?plain=1#L377
 */
export const openEnum = <Schema extends z.ZodTypeAny>(schema: Schema) =>
  z.union([schema, z.string().brand<"UnknownEnumValue">()]);

/** The page a list endpoint returns alongside its items. */
export const paginationResponse = z
  .object({
    limit: z.number().int().min(1).openapi({ description: "Maximum number of items on a page." }),
    page: z.number().int().min(1).openapi({ description: "The page returned, counting from 1." }),
    total: z.number().int().min(0).openapi({ description: "Total number of items across all pages." }),
    totalPages: z.number().int().min(0).openapi({ description: "Number of pages at this page size." }),
  })
  .openapi({ ref: "Pagination" });

/**
 * The query schema of a list endpoint: its `limit` and `page`, to extend with
 * any other parameters the list takes. Every list counts pages from 1; how
 * many items a page holds by default, and at most, is the list's own choice.
 */
export const paginationQuery = ({
  defaultLimit,
  maxLimit,
  maxPage,
}: {
  defaultLimit: number;
  maxLimit: number;
  maxPage?: number;
}) =>
  z.object({
    limit: z.coerce.number().int().min(1).max(maxLimit).default(defaultLimit).openapi({
      description: "The number of items per page",
      examples: [defaultLimit],
    }),
    page: (maxPage === undefined
      ? z.coerce.number().int().min(1)
      : z.coerce.number().int().min(1).max(maxPage)
    )
      .default(1)
      .openapi({
        description: "The page number to retrieve",
        examples: [1],
      }),
  });

/**
 * A 200 response whose body is `bodySchema` with `success: true` added. A
 * description given to `bodySchema` with `.openapi()` describes the body.
 */
export function describeSuccessResponse(
  description: string,
  bodySchema: z.ZodObject<any> = z.object({})
) {
  return {
    200: {
      description,
      content: {
        "application/json": {
          schema: zodResolver(
            z
              .object({
                success: z.literal(true),
              })
              .extend(bodySchema.shape)
              .openapi({ description: bodySchema._def.zodOpenApi?.openapi?.description })
          ),
        },
      },
    },
  };
}

/**
 * The body of every error response: `success: false`, the messages that say
 * what went wrong, and the ID of the request. `actionFailure` and the request
 * validator both answer with it; the request ID middleware adds `requestId`.
 */
const errorResponse = z
  .object({
    errors: z.record(z.string(), z.array(z.string())).openapi({
      description:
        "What went wrong, per field of the request. Messages about the request as a whole are under `root`, or under the empty key when the request validator rejects it.",
    }),
    success: z.literal(false),
    requestId: z.string().openapi({
      description:
        "The ID of the request, also returned in the `Recommand-Request-Id` header. Include it when you contact support.",
      examples: ["req_01JFB3Q4ZK8M2N6P7R9S0T1V2W"],
    }),
  })
  .openapi({ ref: "ErrorResponse" });

/**
 * The description and component name given to a body schema with `.openapi()`,
 * for a schema built from it: `extend` keeps neither.
 */
export const bodySchemaMetadata = (bodySchema: z.AnyZodObject): { description?: string; ref?: string } => {
  const { description, ref } = bodySchema._def.zodOpenApi?.openapi ?? {};

  return { description, ...(ref ? { ref } : {}) };
};

/**
 * A response with an error status, whose body is the error body with the
 * fields of `bodySchema` added, for a route that says more than the messages.
 * A description given to `bodySchema` with `.openapi()` describes the body, and a
 * `ref` names it as a component, so clients generated from the document give it
 * that name.
 */
export function describeErrorResponse(
  status: number,
  description: string,
  bodySchema: z.ZodObject<any> = z.object({})
) {
  return {
    [status]: {
      description,
      content: {
        "application/json": {
          schema: zodResolver(
            errorResponse
              .extend(bodySchema.shape)
              .openapi(bodySchemaMetadata(bodySchema))
          ),
        },
      },
    },
  };
}

// Optional, since an operation can refuse for other reasons too, such as a team
// without access to its documents, and those answers carry no `code`
export const insufficientPermissionBody = z
  .object({
    code: openEnum(z.enum(["insufficient_permission", "outside_resource_scope", "two_factor_required"])).optional().openapi({
      description:
        "`insufficient_permission` when the credential lacks the permission the operation requires. `outside_resource_scope` when it holds the permission for some resources only and the request needs it for the whole team or asks for other resources in its query or body. The message names the permission. A resource named in the path that such a credential doesn't reach is answered as one that doesn't exist, with the operation's `404`. `two_factor_required` when the team requires two-factor authentication and the user who connected the app hasn't set it up; API keys don't get it. Other `403` responses of the operation come without it.",
    }),
  })
  .openapi({ ref: "InsufficientPermissionErrorResponse" });

/** The failure envelope for a credential that lacks a permission, with a code clients can act on. */
export const insufficientPermission = (permissionId: string) => ({
  ...actionFailure(`This operation needs the ${permissionId} permission.`),
  code: "insufficient_permission" as const,
});

const inputDetail = z
  .object({
    message: z.string(),
    path: z.string().openapi({
      description: "Dotted path of the field the message applies to.",
    }),
  })
  .openapi({ ref: "InputDetail" });

const invalidInputDetail = inputDetail
  .extend({
    unionErrors: z
      .array(z.array(inputDetail))
      .optional()
      .openapi({
        description:
          "For a union of schemas, the failures of every variant, in the order the variants are declared.",
      }),
  })
  .openapi({ ref: "InvalidInputDetail" });

/**
 * The body of a 400 the request validator answers when the request does not
 * match its schema.
 *
 * On top of the `errors` map every error response carries, it adds
 * `invalidInputDetails`: the same failures as a list, each with the path it
 * applies to. For a union of schemas it also carries the failures of every
 * variant, so a caller can see why the other variants were not a match. The
 * field is optional, because a 400 the route raises itself answers with the
 * plain error body.
 */
export const validationErrorResponse = errorResponse
  .extend({
    invalidInputDetails: z
      .array(invalidInputDetail)
      .optional()
      .openapi({
        description:
          "Present when the request body or query did not match the schema.",
      }),
  })
  .openapi({ ref: "ValidationErrorResponse" });

/** The 400 a route answers when the request does not match its schema. */
export const describeValidationErrorResponse = (description: string) => ({
  400: {
    description,
    content: {
      "application/json": { schema: zodResolver(validationErrorResponse) },
    },
  },
});
