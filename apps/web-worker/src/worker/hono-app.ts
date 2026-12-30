import { registerDevices } from "./devices.js";
import { authorizeDevice, inspectDeviceAccess } from "./persistence/postgres/devices.js";
import { registerManagement } from "./management.js";
import type { SessionStore } from "./persistence/postgres/web-sessions.js";
import { localApi, registerMagicLinks } from "./magic-link.js";
import { Hono } from "hono";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ZodError } from "zod";
import {
  branchName,
  envelopeValidationRequestSchema,
  openApiDocument,
  pullRequestSchema,
  pushCommitRequestSchema,
  pushIntentRequestSchema,
  repositoryScope,
  rotationRequestSchema,
  serviceAccountAuthorizeRequestSchema
} from "@wenvy/contracts";
import {
  authorizeServiceAccount,
  createSnapshotObjectKey,
  sha256Hex,
  serviceAccountCredentialFailure,
  type ServiceAccountOperation,
  validateEnvelopePayload,
  verifyGithubWebhookSignature
} from "@wenvy/domain";
import {
  createServiceAccountTokenRepository,
  type ServiceAccountTokenRecord,
  type ServiceAccountTokenRepository
} from "./persistence/postgres/service-account-token-repository.js";
import type { WorkerEnv } from "./worker-env.js";

type AppBindings = {
  Bindings: WorkerEnv;
};

type AppContext = Context<AppBindings>;

interface HonoAppOptions {
  readonly sessions?: SessionStore;
  readonly serviceAccountTokenRepository?: ServiceAccountTokenRepository;
}

type SyncActor =
  | { actorType: "service-account"; actorServiceAccountId: string; organizationId?: string }
  | { actorType: "user"; actorUserId: string; organizationId: string; deviceId: string };

function auditIdentity(actor: SyncActor) {
  if (actor.actorType === "service-account") return actor;
  return { actorType: actor.actorType, actorUserId: actor.actorUserId, organizationId: actor.organizationId };
}

interface SnapshotCommit {
  readonly commit: string;
  readonly parentCommit: string | null;
  readonly objectKey: string;
  readonly ciphertextSha256: string;
  readonly ciphertextSize: number;
  readonly repoKeyVersion: number;
  readonly createdAt: string;
}

export function createHonoApp(options: HonoAppOptions = {}): Hono<AppBindings> {
  const app = new Hono<AppBindings>();

  app.use(
    "*",
    cors({
      origin: isAllowedDashboardOrigin,
      credentials: true,
      allowMethods: ["GET", "POST", "PUT", "OPTIONS"],
      allowHeaders: [
        "authorization",
        "content-type",
        "x-ciphertext-sha256",
        "x-wenvy-branch",
        "x-wenvy-repo-id"
      ],
      exposeHeaders: [
        "x-ciphertext-sha256",
        "x-ciphertext-size",
        "x-repo-key-version",
        "x-wenvy-commit-id"
      ],
      maxAge: 86400
    })
  );

  app.get("/health", (context) =>
    context.json({
      ok: true,
      service: "wenvy",
      runtime: "cloudflare-workers"
    })
  );

  app.get("/openapi.json", (context) => context.json(openApiDocument));

  registerMagicLinks(app, options.sessions);
  registerManagement(app);
  registerDevices(app);

  app.get("/v1/repos/:repoId/branches/:branch/access", async context => {
    context.header("Cache-Control", "no-store");
    const token = readBearerToken(context.req.header("Authorization"));
    if (!token) return context.json({ error: "credential-required" }, 401);
    const secure = new URL(context.req.url).protocol === "https:";
    if (!secure && (!localApi(context) || /^wd1_/u.test(token))) {
      return context.json({ error: "https-required" }, 403);
    }
    const repoId = repositoryScope.shape.repoId.parse(context.req.param("repoId"));
    const branch = context.req.param("branch");
    const validPushBranch = branchName.safeParse(branch).success;

    if (/^wd1_[a-f0-9]{64}$/u.test(token)) {
      const access = await inspectDeviceAccess(context.env.WENVY_DB.connectionString, token, repoId);
      return access
        ? context.json({ pull: access.pull, push: access.push && validPushBranch })
        : context.json({ error: "invalid-or-expired-device-session" }, 401);
    }

    const repository = options.serviceAccountTokenRepository ?? createServiceAccountTokenRepository(context.env);
    const record = await repository.findByTokenHash({ tokenHash: await sha256Hex(token) });
    if (!record) return context.json({ error: "credential-invalid" }, 401);
    const now = new Date();
    const failure = serviceAccountCredentialFailure(record.policy, now);
    if (failure) return context.json({ error: failure }, 401);
    if (record.repoId !== repoId) return context.json({ pull: false, push: false });

    const input = { token: record.policy, branchName: branch, now };
    return context.json({
      pull: authorizeServiceAccount({ ...input, operation: "pull" }).allowed,
      push: validPushBranch && authorizeServiceAccount({ ...input, operation: "push" }).allowed
    });
  });

  app.post("/v1/repos/:repoId/branches/:branch/push/intent", async (context) => {
    const repoId = context.req.param("repoId");
    const branch = context.req.param("branch");
    await requireSyncAuthorization(context, options, {
      repoId,
      branch,
      operation: "push",
      action: "branch.push.intent"
    });
    const input = pushIntentRequestSchema.parse(await context.req.json());
    const id = context.env.REPO_BRANCH_COORDINATOR.idFromName(`${repoId}:${branch}`);
    const stub = context.env.REPO_BRANCH_COORDINATOR.get(id);

    return stub.fetch("https://repo-branch-coordinator/write-intent", {
      method: "POST",
      body: JSON.stringify({
        repoId,
        branch,
        ...input
      })
    });
  });

  app.post("/v1/repos/:repoId/branches/:branch/push/commit", async (context) => {
    const repoId = context.req.param("repoId");
    const branch = context.req.param("branch");
    const actor = await requireSyncAuthorization(context, options, {
      repoId,
      branch,
      operation: "push",
      action: "branch.push.commit"
    });
    const input = pushCommitRequestSchema.parse(await context.req.json());
    await verifyUploadedSnapshotBlob(context, {
      repoId,
      branch,
      ...input
    });
    const id = context.env.REPO_BRANCH_COORDINATOR.idFromName(`${repoId}:${branch}`);
    const stub = context.env.REPO_BRANCH_COORDINATOR.get(id);

    const response = await stub.fetch("https://repo-branch-coordinator/finalize-push", {
      method: "POST",
      body: JSON.stringify({
        repoId,
        branch,
        expectedHead: input.expectedHead,
        commit: input.commitId,
        parentCommit: input.parentCommitId,
        idempotencyKey: input.idempotencyKey,
        payloadFingerprint: input.payloadFingerprint,
        objectKey: input.objectKey,
        ciphertextSha256: input.ciphertextSha256,
        ciphertextSize: input.ciphertextSize,
        repoKeyVersion: input.repoKeyVersion,
        createdAt: input.createdAt ?? new Date().toISOString()
      })
    });

    if (response.ok) {
      const decision = (await response.clone().json()) as {
        readonly status?: string;
        readonly commit?: string;
        readonly headCommit?: string;
      };
      if (decision.status === "committed" && decision.commit) {
        await context.env.AUDIT_QUEUE.send({
          action: "branch.push.committed",
          ...auditIdentity(actor),
          result: "success",
          targetType: "repo-branch",
          targetId: `${repoId}:${branch}`,
          metadata: {
            ...(actor.actorType === "user" && { deviceId: actor.deviceId }),
            repoId,
            branch,
            commit: decision.commit,
            headCommit: decision.headCommit ?? decision.commit,
            ciphertextSha256: input.ciphertextSha256,
            repoKeyVersion: input.repoKeyVersion
          },
          occurredAt: new Date().toISOString()
        });
      }
    }

    return response;
  });

  app.post("/v1/repos/:repoId/branches/:branch/pull", async (context) => {
    const repoId = context.req.param("repoId");
    const branch = context.req.param("branch");
    const actor = await requireSyncAuthorization(context, options, {
      repoId,
      branch,
      operation: "pull",
      action: "branch.pull"
    });
    const input = pullRequestSchema.parse(await context.req.json());
    const id = context.env.REPO_BRANCH_COORDINATOR.idFromName(`${repoId}:${branch}`);
    const stub = context.env.REPO_BRANCH_COORDINATOR.get(id);

    const response = await stub.fetch("https://repo-branch-coordinator/pull", {
      method: "POST",
      body: JSON.stringify({
        repoId,
        branch,
        ...input
      })
    });
    if (response.ok) {
      await context.env.AUDIT_QUEUE.send({
        action: "branch.pull",
        ...auditIdentity(actor),
        result: "success",
        targetType: "repo-branch",
        targetId: `${repoId}:${branch}`,
        metadata: {
          ...(actor.actorType === "user" && { deviceId: actor.deviceId }),
          repoId,
          branch
        },
        occurredAt: new Date().toISOString()
      });
    }

    return response;
  });

  app.get("/v1/repos/:repoId/branches/:branch/blobs/:commitId", async (context) => {
    const repoId = context.req.param("repoId");
    const branch = context.req.param("branch");
    const commitId = context.req.param("commitId");
    await requireSyncAuthorization(context, options, {
      repoId,
      branch,
      operation: "pull",
      action: "blob.download"
    });

    const snapshot = await currentBranchSnapshot(context, repoId, branch);
    if (!snapshot || snapshot.commit !== commitId) {
      throw jsonHttpException(404, "not-found", "snapshot blob is not current for this branch");
    }

    const object = await context.env.WENVY_BLOBS.get(snapshot.objectKey);
    if (!object) {
      throw jsonHttpException(404, "not-found", "snapshot blob is missing");
    }
    const ciphertext = await object.arrayBuffer();
    const actualSha256 = await sha256BytesHex(ciphertext);
    if (actualSha256 !== snapshot.ciphertextSha256 || ciphertext.byteLength !== snapshot.ciphertextSize) {
      throw jsonHttpException(409, "blob-integrity-mismatch", "snapshot blob metadata does not match stored bytes");
    }

    return new Response(ciphertext, {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        "x-ciphertext-sha256": snapshot.ciphertextSha256,
        "x-wenvy-commit-id": snapshot.commit,
        "x-ciphertext-size": String(snapshot.ciphertextSize),
        "x-repo-key-version": String(snapshot.repoKeyVersion),
        "content-length": String(ciphertext.byteLength)
      }
    });
  });

  app.post("/v1/service-accounts/authorize", async (context) => {
    const input = serviceAccountAuthorizeRequestSchema.parse(await context.req.json());
    const decision = authorizeServiceAccount({
      token: {
        status: input.status,
        ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
        ...(input.revokedAt ? { revokedAt: input.revokedAt } : {}),
        allowedBranches: input.allowedBranches,
        capabilities: input.capabilities
      },
      branchName: input.branchName,
      operation: input.operation,
      now: new Date(input.now)
    });

    return context.json(decision, { status: decision.allowed ? 200 : 403 });
  });

  app.post("/v1/envelopes/validate", async (context) => {
    const input = envelopeValidationRequestSchema.parse(await context.req.json());
    const result = validateEnvelopePayload(input.envelope);
    return context.json(result, { status: result.valid ? 200 : 400 });
  });

  app.put("/v1/blobs/:commitId", async (context) => {
    const commitId = context.req.param("commitId");
    const repoId = context.req.header("x-wenvy-repo-id");
    const branch = context.req.header("x-wenvy-branch");
    if (!repoId || !branch) {
      throw jsonHttpException(400, "invalid-request", "x-wenvy-repo-id and x-wenvy-branch are required");
    }
    await requireSyncAuthorization(context, options, {
      repoId,
      branch,
      operation: "push",
      action: "blob.upload"
    });
    const ciphertextSha256 = context.req.header("x-ciphertext-sha256");
    if (!ciphertextSha256) {
      throw new HTTPException(400, { message: "x-ciphertext-sha256 is required" });
    }

    const body = await context.req.arrayBuffer();
    const actualSha256 = await sha256BytesHex(body);
    if (actualSha256 !== ciphertextSha256) {
      throw new HTTPException(400, { message: "ciphertext SHA-256 mismatch" });
    }

    const objectKey = createSnapshotObjectKey({ commitId, ciphertextSha256 });
    await context.env.WENVY_BLOBS.put(objectKey, body, {
      httpMetadata: { contentType: "application/octet-stream" },
      customMetadata: {
        ciphertextSha256,
        commitId,
        repoId,
        branch,
        ciphertextSize: String(body.byteLength)
      }
    });

    return context.json({ objectKey, ciphertextSha256 });
  });

  app.post("/v1/rotations", async (context) => {
    const input = rotationRequestSchema.parse(await context.req.json());
    await context.env.ROTATION_QUEUE.send({
      ...input,
      requestedAt: new Date().toISOString()
    });
    return context.json({ queued: true, rotationId: input.rotationId });
  });

  app.post("/webhooks/github", async (context) => {
    const rawBody = await context.req.text();
    const secret = context.env.GITHUB_WEBHOOK_SECRET;
    if (!secret) {
      throw new HTTPException(500, { message: "GitHub webhook secret is not configured" });
    }

    const payloadSha256 = await sha256TextHex(rawBody);
    const valid = await verifyGithubWebhookSignature({
      secret,
      rawBody,
      signatureHeader: context.req.header("X-Hub-Signature-256") ?? null
    });

    const deliveryId = context.req.header("X-GitHub-Delivery");
    const event = context.req.header("X-GitHub-Event");
    if (!deliveryId || !event) {
      throw new HTTPException(400, { message: "GitHub delivery and event headers are required" });
    }

    const deliveryStub = context.env.GITHUB_DELIVERY_COORDINATOR.get(
      context.env.GITHUB_DELIVERY_COORDINATOR.idFromName(deliveryId)
    );
    const receiptResponse = await deliveryStub.fetch("https://github-delivery-coordinator/record", {
      method: "POST",
      body: JSON.stringify({
        deliveryId,
        event,
        receivedAt: new Date().toISOString(),
        payloadSha256,
        signatureValid: valid
      })
    });

    if (!valid) {
      return receiptResponse;
    }

    const receipt = (await receiptResponse.json()) as { readonly status: string };
    if (receipt.status === "duplicate") {
      return context.json({ queued: false, duplicate: true, deliveryId });
    }
    if (receipt.status === "delivery-replay") {
      return context.json({ queued: false, reason: "delivery-replay", deliveryId }, 409);
    }

    await context.env.GITHUB_SYNC_QUEUE.send({
      deliveryId,
      event,
      receivedAt: new Date().toISOString(),
      rawBody
    });

    return context.json({ queued: true, deliveryId });
  });

  app.notFound((context) => context.json({ error: "not-found" }, 404));

  app.onError((error, context) => {
    if (error instanceof ZodError) {
      return context.json(
        {
          error: "invalid-request",
          message: error.issues.map((issue) => issue.message).join("; ")
        },
        400
      );
    }

    if (error instanceof HTTPException) {
      return error.getResponse();
    }
    return context.json({ error: "internal-error" }, 500);
  });

  return app;
}

function isAllowedDashboardOrigin(origin: string): string | undefined {
  if (
    origin === "https://dash.wenvy.dev" ||
    origin === "https://wenvy.dev" ||
    origin === "https://www.wenvy.dev" ||
    origin === "http://127.0.0.1:4322" ||
    origin === "http://localhost:4322"
  ) {
    return origin;
  }
  return undefined;
}

async function requireSyncAuthorization(
  context: AppContext,
  options: HonoAppOptions,
  input: {
    readonly repoId: string;
    readonly branch: string;
    readonly operation: Extract<ServiceAccountOperation, "pull" | "push">;
    readonly action: string;
  }
): Promise<SyncActor> {
  const token = readBearerToken(context.req.header("Authorization"));
  if (!token) {
    throw jsonHttpException(401, "unauthorized", "bearer token is required");
  }

  if (input.operation === "push") branchName.parse(input.branch);
  if (/^wd1_[a-f0-9]{64}$/u.test(token)) {
    if (new URL(context.req.url).protocol !== "https:") throw jsonHttpException(403, "forbidden", "HTTPS required");
    const actor = await authorizeDevice(context.env.WENVY_DB.connectionString, token, input);
    if (actor === null) throw jsonHttpException(401, "unauthorized", "device login required");
    if (!actor) throw jsonHttpException(403, "forbidden", "device access denied");
    return { actorType: "user", actorUserId: actor.userId, organizationId: actor.organizationId, deviceId: actor.deviceId };
  }
  const repository = options.serviceAccountTokenRepository ?? createServiceAccountTokenRepository(context.env);
  const record = await repository.findByTokenHash({
    tokenHash: await sha256Hex(token),
    repoId: input.repoId
  });
  if (!record) {
    throw jsonHttpException(401, "unauthorized", "bearer token is invalid");
  }

  const now = new Date();
  const decision = authorizeServiceAccount({
    token: record.policy,
    branchName: input.branch,
    operation: input.operation,
    now
  });
  if (!decision.allowed) {
    await auditDeniedServiceAccountAction(context, record, {
      repoId: input.repoId,
      branch: input.branch,
      action: input.action,
      reason: decision.reason
    });
    throw jsonHttpException(403, "forbidden", decision.reason);
  }

  await repository.markLastUsed({
    tokenId: record.tokenId,
    usedAt: now.toISOString()
  });

  return {
    actorType: "service-account",
    actorServiceAccountId: record.serviceAccountId,
    ...(record.organizationId && { organizationId: record.organizationId })
  };
}

async function auditDeniedServiceAccountAction(
  context: AppContext,
  actor: ServiceAccountTokenRecord,
  input: {
    readonly repoId: string;
    readonly branch: string;
    readonly action: string;
    readonly reason: string;
  }
): Promise<void> {
  await context.env.AUDIT_QUEUE.send({
    action: input.action,
    actorType: "service-account",
    ...(actor.organizationId ? { organizationId: actor.organizationId } : {}),
    actorServiceAccountId: actor.serviceAccountId,
    result: "denied",
    targetType: "repo-branch",
    targetId: `${input.repoId}:${input.branch}`,
    metadata: {
      repoId: input.repoId,
      branch: input.branch,
      reason: input.reason
    },
    occurredAt: new Date().toISOString()
  });
}

function readBearerToken(header: string | undefined): string | null {
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/iu.exec(header.trim());
  return match?.[1] ?? null;
}

function jsonHttpException(status: ContentfulStatusCode, error: string, message: string): HTTPException {
  return new HTTPException(status, {
    res: Response.json({ error, message }, { status })
  });
}

async function verifyUploadedSnapshotBlob(
  context: AppContext,
  input: {
    readonly commitId: string;
    readonly objectKey: string;
    readonly ciphertextSha256: string;
    readonly ciphertextSize: number;
    readonly repoId: string;
    readonly branch: string;
  }
): Promise<void> {
  const expectedObjectKey = createSnapshotObjectKey({
    commitId: input.commitId,
    ciphertextSha256: input.ciphertextSha256
  });
  if (input.objectKey !== expectedObjectKey) {
    throw jsonHttpException(409, "blob-metadata-mismatch", "snapshot object key does not match commit and ciphertext hash");
  }

  const object = await context.env.WENVY_BLOBS.head(expectedObjectKey);
  if (!object) {
    throw jsonHttpException(409, "missing-blob", "snapshot blob must be uploaded before push finalization");
  }
  if (
    object.size !== input.ciphertextSize ||
    object.customMetadata?.ciphertextSha256 !== input.ciphertextSha256 ||
    object.customMetadata?.commitId !== input.commitId ||
    object.customMetadata?.repoId !== input.repoId ||
    object.customMetadata?.branch !== input.branch ||
    object.customMetadata?.ciphertextSize !== String(input.ciphertextSize)
  ) {
    throw jsonHttpException(409, "blob-metadata-mismatch", "uploaded blob metadata does not match push finalization");
  }
}

async function currentBranchSnapshot(
  context: AppContext,
  repoId: string,
  branch: string
): Promise<SnapshotCommit | null> {
  const id = context.env.REPO_BRANCH_COORDINATOR.idFromName(`${repoId}:${branch}`);
  const stub = context.env.REPO_BRANCH_COORDINATOR.get(id);
  const response = await stub.fetch("https://repo-branch-coordinator/pull", {
    method: "POST",
    body: JSON.stringify({
      repoId,
      branch,
      knownHead: null
    })
  });
  if (!response.ok) {
    throw jsonHttpException(409, "pull-conflict", "branch snapshot metadata is unavailable");
  }
  const decision = (await response.json()) as {
    readonly snapshot?: SnapshotCommit | null;
  };
  return decision.snapshot ?? null;
}

async function sha256TextHex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256BytesHex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
