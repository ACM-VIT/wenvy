import type { Hono } from "hono";
import type { z } from "zod";
import * as schemas from "@wenvy/contracts";
import { manage } from "./management.js";
import type { WebContext } from "./magic-link.js";
import * as store from "./persistence/postgres/service-credentials.js";
import type { WorkerEnv } from "./worker-env.js";

async function body<T>(context: WebContext, schema: z.ZodType<T>) {
  return schema.parse(await context.req.json().catch(() => null));
}

export function registerServiceCredentials(app: Hono<{ Bindings: WorkerEnv }>) {
  app.get("/v1/manage/service-accounts", context => {
    const { organizationId } = schemas.organizationScope.parse(context.req.query());
    return manage(context, "service-account.list", { organizationId, type: "organization", id: organizationId },
      actor => store.listServiceAccounts(actor, organizationId));
  });

  app.post("/v1/manage/service-accounts", async context => {
    const { organizationId, name } = await body(context, schemas.createServiceAccount);
    const id = crypto.randomUUID();
    return manage(context, "service-account.create", { organizationId, type: "service-account", id },
      actor => store.createServiceAccount(actor, organizationId, id, name));
  });

  app.post("/v1/manage/service-accounts/status", async context => {
    const input = await body(context, schemas.setServiceAccountStatus);
    return manage(context, "service-account.status", {
      organizationId: input.organizationId, type: "service-account", id: input.accountId,
      metadata: { status: input.status }
    }, actor => store.setServiceAccountStatus(actor, input, input.status));
  });

  app.get("/v1/manage/service-tokens", context => {
    const input = schemas.serviceAccountScope.parse(context.req.query());
    return manage(context, "service-token.list", {
      organizationId: input.organizationId, type: "service-account", id: input.accountId
    }, actor => store.listServiceTokens(actor, input));
  });

  app.post("/v1/manage/service-tokens", async context => {
    const input = await body(context, schemas.issueServiceToken);
    const id = crypto.randomUUID();
    return manage(context, "service-token.issue", {
      organizationId: input.organizationId, type: "service-token", id,
      metadata: { accountId: input.accountId, repoId: input.repoId, capabilities: input.capabilities }
    }, actor => store.issueServiceToken(actor, input, id, input));
  });

  app.post("/v1/manage/service-tokens/rotate", async context => {
    const input = await body(context, schemas.rotateServiceToken);
    const id = crypto.randomUUID();
    return manage(context, "service-token.rotate", {
      organizationId: input.organizationId, type: "service-token", id,
      metadata: { accountId: input.accountId, replacesTokenId: input.tokenId }
    }, actor => store.rotateServiceToken(actor, input, id, input.lifetimeSeconds));
  });

  app.post("/v1/manage/service-tokens/revoke", async context => {
    const input = await body(context, schemas.serviceTokenScope);
    return manage(context, "service-token.revoke", {
      organizationId: input.organizationId, type: "service-token", id: input.tokenId,
      metadata: { accountId: input.accountId }
    }, actor => store.revokeServiceToken(actor, input));
  });
}
