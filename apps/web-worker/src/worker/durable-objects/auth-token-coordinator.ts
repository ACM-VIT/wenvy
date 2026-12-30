import { consumeSingleUseToken, type SingleUseTokenState } from "@wenvy/domain";

type PendingLogin = SingleUseTokenState & { email: string };

export class AuthTokenCoordinator implements DurableObject {
  private readonly ctx: DurableObjectState;

  constructor(ctx: DurableObjectState, env: unknown) {
    void env;
    this.ctx = ctx;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/register") {
      return this.register(request);
    }
    if (request.method === "POST" && url.pathname === "/verify") {
      return this.verify(request);
    }
    return Response.json({ error: "not-found" }, { status: 404 });
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  private async register(request: Request): Promise<Response> {
    const input = (await request.json()) as PendingLogin;
    await this.ctx.storage.setAlarm(Date.parse(input.expiresAt));
    await this.ctx.storage.put<PendingLogin>("token", input);
    return Response.json({ registered: true });
  }

  private async verify(request: Request): Promise<Response> {
    const input = (await request.json()) as {
      readonly browserFingerprintHash?: string;
      readonly ipAddress?: string;
    };
    const token = await this.ctx.storage.get<PendingLogin>("token");
    if (!token) return Response.json({ status: "missing" }, { status: 404 });

    const result = consumeSingleUseToken({
      token,
      now: new Date(),
      ...(input.browserFingerprintHash ? { browserFingerprintHash: input.browserFingerprintHash } : {}),
      ...(input.ipAddress ? { ipAddress: input.ipAddress } : {})
    });

    // PostgreSQL consumes the token atomically with the session insert.
    return result.status === "consumed"
      ? Response.json({ email: token.email, expiresAt: token.expiresAt })
      : Response.json(result, { status: 409 });
  }
}
