/**
 * Minimal, testable wrapper around the Admin GraphQL client from
 * `authenticate.admin(request)` / `unauthenticated.admin(shop)`.
 */
export interface AdminClient {
  graphql(
    query: string,
    options?: { variables?: Record<string, unknown> },
  ): Promise<{ json(): Promise<unknown> }>;
}

export class ShopifyGraphqlError extends Error {
  constructor(
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ShopifyGraphqlError";
  }
}

export interface UserError {
  field?: string[] | null;
  message: string;
  code?: string | null;
}

interface GraphqlEnvelope<T> {
  data?: T;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
}

export interface GqlOptions {
  /** Max attempts when throttled. Default 4. */
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Run a query/mutation and return `data`. Throws ShopifyGraphqlError on
 * top-level GraphQL errors and retries with backoff when throttled.
 */
export async function gql<T>(
  admin: AdminClient,
  query: string,
  variables?: Record<string, unknown>,
  options: GqlOptions = {},
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 4;
  const sleep = options.sleep ?? defaultSleep;
  for (let attempt = 1; ; attempt++) {
    const response = await admin.graphql(query, variables ? { variables } : undefined);
    const body = (await response.json()) as GraphqlEnvelope<T>;
    if (body.errors?.length) {
      const throttled = body.errors.some((e) => e.extensions?.code === "THROTTLED");
      if (throttled && attempt < maxAttempts) {
        await sleep(500 * 2 ** (attempt - 1));
        continue;
      }
      throw new ShopifyGraphqlError(
        body.errors.map((e) => e.message).join("; "),
        body.errors,
      );
    }
    if (!body.data) throw new ShopifyGraphqlError("Empty GraphQL response");
    return body.data;
  }
}

/** Throw if a mutation returned userErrors. */
export function assertNoUserErrors(
  operation: string,
  userErrors: UserError[] | null | undefined,
): void {
  if (userErrors && userErrors.length > 0) {
    throw new ShopifyGraphqlError(
      `${operation} failed: ${userErrors.map((e) => e.message).join("; ")}`,
      userErrors,
    );
  }
}
