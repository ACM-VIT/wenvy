import { cleanExpiredDevices } from "./persistence/postgres/devices.js";
import { dispatchInvitationMail } from "./persistence/postgres/invitation-mail.js";
import { PostgresSessions } from "./persistence/postgres/web-sessions.js";
import { createHonoApp } from "./hono-app.js";
import { AuthTokenCoordinator } from "./durable-objects/auth-token-coordinator.js";
import { GithubDeliveryCoordinator } from "./durable-objects/github-delivery-coordinator.js";
import { RateLimitCoordinator } from "./durable-objects/rate-limit-coordinator.js";
import { RepoBranchCoordinator } from "./durable-objects/repo-branch-coordinator.js";
import { dispatchQueue } from "./queue-consumers/queue-dispatch.js";
import { RotationWorkflow } from "./workflows/rotation-workflow.js";
import type { WorkerEnv } from "./worker-env.js";

const app = createHonoApp();

export {
  AuthTokenCoordinator,
  GithubDeliveryCoordinator,
  RateLimitCoordinator,
  RepoBranchCoordinator,
  RotationWorkflow
};

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    return app.fetch(request, env, ctx);
  },
  queue(batch: MessageBatch<unknown>, env: WorkerEnv, ctx: ExecutionContext): Promise<void> {
    return dispatchQueue(batch, env, ctx);
  },
  async scheduled(event: ScheduledEvent, env: WorkerEnv): Promise<void> {
    if (event.cron === "*/5 * * * *") {
      await dispatchInvitationMail(env);
      return;
    }
    await Promise.all([
      cleanExpiredDevices(env.WENVY_DB.connectionString),
      new PostgresSessions(env.WENVY_DB.connectionString).pruneInactive(),
      env.ENVELOPE_CHECK_QUEUE.send({
        scopeType: "team",
        scopeId: "scheduled-envelope-check",
        requestedAt: new Date().toISOString()
      })
    ]);
  }
};
