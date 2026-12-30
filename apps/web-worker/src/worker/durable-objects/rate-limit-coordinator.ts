interface RateLimitInput {
  readonly key: string;
  readonly limit: number;
  readonly windowSeconds: number;
  readonly nowEpochSeconds: number;
}

interface RateLimitBucket {
  readonly windowStart: number;
  readonly count: number;
}

export class RateLimitCoordinator implements DurableObject {
  private readonly ctx: DurableObjectState;

  constructor(ctx: DurableObjectState, env: unknown) {
    void env;
    this.ctx = ctx;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/consume") {
      return Response.json({ error: "not-found" }, { status: 404 });
    }

    const input = (await request.json()) as RateLimitInput;
    const bucketKey = `rate:${input.key}`;
    const windowStart = Math.floor(input.nowEpochSeconds / input.windowSeconds) * input.windowSeconds;
    const count = await this.ctx.storage.transaction(async transaction => {
      const current = await transaction.get<RateLimitBucket>(bucketKey);
      const count = current?.windowStart === windowStart ? current.count + 1 : 1;
      await transaction.put(bucketKey, { windowStart, count });
      return count;
    });

    return Response.json(
      {
        allowed: count <= input.limit,
        remaining: Math.max(input.limit - count, 0),
        resetAtEpochSeconds: windowStart + input.windowSeconds
      },
      { status: count <= input.limit ? 200 : 429 }
    );
  }
}
