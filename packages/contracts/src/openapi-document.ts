import * as credentials from "./service-credentials.js";
import * as devices from "./devices.js";
import { z } from "zod";
import { consumeTokenRequestSchema } from "./http-contracts.js";
import * as management from "./management.js";

export interface OpenApiDocument {
  readonly openapi: "3.1.0";
  readonly info: {
    readonly title: string;
    readonly version: string;
  };
  readonly paths: Record<string, Record<string, OpenApiOperation>>;
  readonly components: {
    readonly securitySchemes: Record<string, unknown>;
    readonly schemas: Record<string, unknown>;
  };
}

export interface OpenApiOperation {
  readonly operationId: string;
  readonly summary: string;
  readonly security?: readonly Record<string, readonly string[]>[];
  readonly requestBody?: unknown;
  readonly parameters?: readonly unknown[];
  readonly responses: Record<string, unknown>;
}

const jsonContent = (schemaRef: string) => ({
  content: {
    "application/json": {
      schema: { $ref: `#/components/schemas/${schemaRef}` }
    }
  }
});

const jsonResponse = (schemaRef: string) => ({
  description: "JSON response",
  ...jsonContent(schemaRef)
});

const errorResponses = {
  "400": jsonResponse("ErrorResponse"),
  "401": jsonResponse("ErrorResponse"),
  "403": jsonResponse("ErrorResponse"),
  "409": jsonResponse("ErrorResponse"),
  "500": jsonResponse("ErrorResponse")
} as const;

function dashboardOperation(operationId: string, summary: string, body?: z.ZodType, query?: z.ZodObject): OpenApiOperation {
  return {
    operationId, summary, security: [{ webSession: [] }],
    ...(query && { parameters: Object.entries(query.shape).map(([name, schema]) => ({
      name, in: "query", required: !schema.isOptional(), schema: z.toJSONSchema(schema)
    })) }),
    ...(body && { requestBody: { required: true, content: {
      "application/json": { schema: z.toJSONSchema(body, { io: "input" }) }
    } } }),
    responses: { "200": { description: summary }, ...errorResponses }
  };
}

function cliOperation(operationId: string, summary: string, authenticated: boolean, body?: z.ZodType): OpenApiOperation {
  return {
    ...dashboardOperation(operationId, summary, body),
    security: authenticated ? [{ bearerAuth: [] }] : [],
    responses: { "200": { description: summary }, "429": jsonResponse("ErrorResponse"), ...errorResponses }
  };
}

export const openApiDocument = {
  openapi: "3.1.0",
  info: {
    title: "Wenvy API",
    version: "0.1.0"
  },
  components: {
    securitySchemes: {
      webSession: { type: "apiKey", in: "cookie", name: "__Host-wenvy-session" },
      bearerAuth: {
        type: "http",
        scheme: "bearer"
      },
      githubWebhookSignature: {
        type: "apiKey",
        in: "header",
        name: "X-Hub-Signature-256"
      }
    },
    schemas: {
      ErrorResponse: {
        type: "object",
        required: ["error"],
        properties: {
          error: { type: "string" },
          message: { type: "string" }
        },
        additionalProperties: false
      },
      HealthResponse: {
        type: "object",
        required: ["ok", "service", "runtime"],
        properties: {
          ok: { type: "boolean" },
          service: { type: "string" },
          runtime: { type: "string" }
        },
        additionalProperties: false
      },
      ConsumeTokenResponse: {
        type: "object",
        required: ["status"],
        properties: {
          status: {
            enum: ["consumed", "expired", "already-used", "browser-mismatch", "ip-mismatch", "missing"]
          },
          consumedAt: { type: "string", format: "date-time" }
        },
        additionalProperties: false
      },
      PushIntentResponse: {
        type: "object",
        required: ["status", "headCommit"],
        properties: {
          status: { enum: ["accepted", "duplicate", "conflict", "idempotency-conflict"] },
          commit: { type: "string" },
          headCommit: { type: ["string", "null"] }
        },
        additionalProperties: true
      },
      PushCommitResponse: {
        type: "object",
        required: ["status", "headCommit"],
        properties: {
          status: {
            enum: [
              "committed",
              "duplicate",
              "conflict",
              "idempotency-conflict",
              "missing-intent",
              "commit-conflict"
            ]
          },
          commit: { type: "string" },
          headCommit: { type: ["string", "null"] },
          snapshot: { $ref: "#/components/schemas/SnapshotCommit" }
        },
        additionalProperties: true
      },
      PullResponse: {
        type: "object",
        required: ["status", "headCommit", "snapshot"],
        properties: {
          status: { enum: ["empty", "up-to-date", "snapshot", "missing-snapshot"] },
          headCommit: { type: ["string", "null"] },
          snapshot: {
            anyOf: [{ $ref: "#/components/schemas/SnapshotCommit" }, { type: "null" }]
          }
        },
        additionalProperties: false
      },
      SnapshotCommit: {
        type: "object",
        required: [
          "commit",
          "parentCommit",
          "objectKey",
          "ciphertextSha256",
          "ciphertextSize",
          "repoKeyVersion",
          "createdAt"
        ],
        properties: {
          commit: { $ref: "#/components/schemas/OpaqueId" },
          parentCommit: { type: ["string", "null"] },
          objectKey: { $ref: "#/components/schemas/SnapshotObjectKey" },
          ciphertextSha256: { $ref: "#/components/schemas/Sha256Hex" },
          ciphertextSize: { type: "integer", minimum: 0 },
          repoKeyVersion: { type: "integer", minimum: 1 },
          createdAt: { type: "string", format: "date-time" }
        },
        additionalProperties: false
      },
      BlobUploadResponse: {
        type: "object",
        required: ["objectKey", "ciphertextSha256"],
        properties: {
          objectKey: { $ref: "#/components/schemas/SnapshotObjectKey" },
          ciphertextSha256: { $ref: "#/components/schemas/Sha256Hex" }
        },
        additionalProperties: false
      },
      AuthorizationDecision: {
        type: "object",
        required: ["allowed", "reason"],
        properties: {
          allowed: { type: "boolean" },
          reason: { type: "string" }
        },
        additionalProperties: false
      },
      EnvelopeValidationResponse: {
        type: "object",
        required: ["valid", "reasons"],
        properties: {
          valid: { type: "boolean" },
          reasons: { type: "array", items: { type: "string" } }
        },
        additionalProperties: false
      },
      RotationResponse: {
        type: "object",
        required: ["queued", "rotationId"],
        properties: {
          queued: { type: "boolean" },
          rotationId: { $ref: "#/components/schemas/OpaqueId" }
        },
        additionalProperties: false
      },
      GithubWebhookResponse: {
        type: "object",
        properties: {
          queued: { type: "boolean" },
          duplicate: { type: "boolean" },
          reason: { type: "string" },
          deliveryId: { type: "string" }
        },
        additionalProperties: false
      },
      RevokeSession: {
        type: "object", required: ["target"], additionalProperties: false,
        properties: { target: { oneOf: [{ enum: ["current", "all"] }, { type: "string", format: "uuid" }] } }
      },
      MagicLinkRequest: {
        type: "object", required: ["email"], additionalProperties: false,
        properties: { email: { type: "string", format: "email" } }
      },
      ConsumeTokenRequest: {
        type: "object",
        required: ["token"],
        properties: {
          token: { type: "string", pattern: "^[a-f0-9]{64}$" }
        },
        additionalProperties: false
      },
      PushIntentRequest: {
        type: "object",
        required: ["expectedHead", "nextCommit", "idempotencyKey"],
        properties: {
          expectedHead: { type: ["string", "null"] },
          nextCommit: { $ref: "#/components/schemas/OpaqueId" },
          idempotencyKey: { $ref: "#/components/schemas/OpaqueId" },
          payloadFingerprint: { $ref: "#/components/schemas/Sha256Hex" }
        },
        additionalProperties: false
      },
      PushCommitRequest: {
        type: "object",
        required: [
          "expectedHead",
          "commitId",
          "parentCommitId",
          "idempotencyKey",
          "objectKey",
          "ciphertextSha256",
          "ciphertextSize",
          "repoKeyVersion"
        ],
        properties: {
          expectedHead: { type: ["string", "null"] },
          commitId: { $ref: "#/components/schemas/OpaqueId" },
          parentCommitId: { type: ["string", "null"] },
          idempotencyKey: { $ref: "#/components/schemas/OpaqueId" },
          payloadFingerprint: { $ref: "#/components/schemas/Sha256Hex" },
          objectKey: { $ref: "#/components/schemas/SnapshotObjectKey" },
          ciphertextSha256: { $ref: "#/components/schemas/Sha256Hex" },
          ciphertextSize: { type: "integer", minimum: 0 },
          repoKeyVersion: { type: "integer", minimum: 1 },
          createdAt: { type: "string", format: "date-time" }
        },
        additionalProperties: false
      },
      PullRequest: {
        type: "object",
        properties: {
          knownHead: { type: ["string", "null"] }
        },
        additionalProperties: false
      },
      ServiceAccountAuthorizeRequest: {
        type: "object",
        required: ["status", "allowedBranches", "capabilities", "branchName", "operation", "now"],
        properties: {
          status: { enum: ["active", "suspended", "revoked"] },
          expiresAt: { type: "string", format: "date-time" },
          revokedAt: { type: "string", format: "date-time" },
          allowedBranches: { type: "array", items: { type: "string" } },
          capabilities: { enum: ["pull-only", "push-and-pull"] },
          branchName: { type: "string" },
          operation: {
            enum: ["pull", "push", "manage-membership", "change-policy", "rotate-key"]
          },
          now: { type: "string", format: "date-time" }
        },
        additionalProperties: false
      },
      EnvelopeValidationRequest: {
        type: "object",
        required: ["envelope"],
        properties: {
          envelope: { type: "object" }
        },
        additionalProperties: false
      },
      RotationRequest: {
        type: "object",
        required: ["rotationId", "scopeType", "scopeId"],
        properties: {
          rotationId: { $ref: "#/components/schemas/OpaqueId" },
          scopeType: { enum: ["team", "repo"] },
          scopeId: { $ref: "#/components/schemas/OpaqueId" }
        },
        additionalProperties: false
      },
      OpaqueId: {
        type: "string",
        pattern: "^[A-Za-z0-9_-]{16,128}$"
      },
      Sha256Hex: {
        type: "string",
        pattern: "^[a-f0-9]{64}$"
      },
      SnapshotObjectKey: {
        type: "string",
        pattern: "^snapshots/[a-f0-9]{2}/[A-Za-z0-9_-]{16,128}/[a-f0-9]{64}\\.enc$"
      }
    }
  },
  paths: {
    "/openapi.json": {
      get: {
        operationId: "getOpenApiDocument",
        summary: "OpenAPI 3.1 document",
        responses: {
          "200": {
            description: "OpenAPI 3.1 document"
          },
          "500": jsonResponse("ErrorResponse")
        }
      }
    },
    "/v1/cli/challenges": {
      post: cliOperation("issueDeviceChallenge", "Issue a single-use device challenge", false, devices.deviceChallenge)
    },
    "/v1/cli/prove": {
      post: cliOperation("proveDeviceKey", "Exchange an SSH signature for pairing or sign-in", false, devices.deviceProof)
    },
    "/v1/cli/devices": {
      get: cliOperation("listCliDevices", "List active and revoked devices", true)
    },
    "/v1/cli/devices/revoke": {
      post: cliOperation("revokeCliDevice", "Revoke a registered key and its sessions", true, devices.deviceFingerprint)
    },
    "/v1/cli/logout": {
      post: cliOperation("endCliSession", "End the current CLI session", true)
    },
    "/v1/manage/devices": {
      get: dashboardOperation("listDevices", "List the current user's devices"),
      post: dashboardOperation("confirmDevice", "Confirm the verified key fingerprint", devices.confirmDevice)
    },
    "/v1/manage/devices/preview": {
      post: dashboardOperation("previewDevice", "Check a pairing code and fingerprint", devices.deviceCode)
    },
    "/v1/manage/devices/revoke": {
      post: dashboardOperation("revokeDevice", "Revoke a lost device", devices.deviceFingerprint)
    },
    "/v1/manage/organizations": {
      get: dashboardOperation("listOrganizations", "List my organizations"),
      post: dashboardOperation("createOrganization", "Create an organization as its owner", management.createOrganization)
    },
    "/v1/manage/service-accounts": {
      get: dashboardOperation("listServiceAccounts", "List organization service accounts", undefined, management.organizationScope),
      post: dashboardOperation("createServiceAccount", "Create an organization service account", credentials.createServiceAccount)
    },
    "/v1/manage/service-accounts/status": {
      post: dashboardOperation("setServiceAccountStatus", "Suspend or resume an organization service account", credentials.setServiceAccountStatus)
    },
    "/v1/manage/service-tokens": {
      get: dashboardOperation("listServiceTokens", "List service token metadata", undefined, credentials.serviceAccountScope),
      post: dashboardOperation("issueServiceToken", "Issue a repository-scoped bearer credential", credentials.issueServiceToken)
    },
    "/v1/manage/service-tokens/revoke": {
      post: dashboardOperation("revokeServiceToken", "Revoke a service token immediately", credentials.serviceTokenScope)
    },
    "/v1/manage/service-tokens/rotate": {
      post: dashboardOperation("rotateServiceToken", "Issue a replacement with the same scope", credentials.rotateServiceToken)
    },
    "/v1/manage/teams": {
      get: dashboardOperation("listTeams", "List accessible teams", undefined, management.organizationScope),
      post: dashboardOperation("createTeam", "Create a team as its owner", management.createTeam)
    },
    "/v1/manage/members": {
      get: dashboardOperation("listMembers", "List member IDs and scoped roles", undefined, management.memberScope)
    },
    "/v1/manage/members/role": {
      post: dashboardOperation("changeRole", "Change an organization or team role", management.changeRole)
    },
    "/v1/manage/invitations": {
      post: {
        ...dashboardOperation("issueInvitation", "Email a scoped invitation code", management.issueInvitation),
        responses: { "200": { description: "Invitation created" }, "429": jsonResponse("ErrorResponse"), ...errorResponses }
      }
    },
    "/v1/manage/invitations/accept": {
      post: dashboardOperation("acceptInvitation", "Redeem a code for the signed-in address", consumeTokenRequestSchema)
    },
    "/v1/manage/invitations/cancel": {
      post: dashboardOperation("cancelInvitation", "Cancel a pending invitation", management.cancelInvitation)
    },
    "/v1/manage/repositories": {
      get: dashboardOperation("listRepositories", "List team repositories", undefined, management.teamScope),
      post: dashboardOperation("createRepository", "Create a team repository", management.createRepository)
    },
    "/v1/manage/repositories/rename": {
      post: dashboardOperation("renameRepository", "Rename a repository", management.renameRepository)
    },
    "/v1/manage/repositories/archive": {
      post: dashboardOperation("archiveRepository", "Archive a repository", management.repositoryScope)
    },
    "/v1/manage/branches": {
      get: dashboardOperation("listBranches", "List repository branch heads", undefined, management.repositoryScope),
      post: dashboardOperation("createBranch", "Create an empty branch", management.createBranch)
    },
    "/health": {
      get: {
        operationId: "getHealth",
        summary: "Health check",
        responses: {
          "200": jsonResponse("HealthResponse"),
          "500": jsonResponse("ErrorResponse")
        }
      }
    },
    "/v1/auth/magic-link/cancel": {
      post: {
        operationId: "cancelMagicLink", summary: "Clear the pending browser login",
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", additionalProperties: false } } }
        },
        responses: { "200": { description: "Cancelled" }, ...errorResponses }
      }
    },
    "/v1/auth/sessions": {
      get: {
        operationId: "listWebSessions", summary: "List the signed-in user's active devices", security: [{ webSession: [] }],
        responses: { "200": { description: "Account email, current session ID and active sessions" }, ...errorResponses }
      }
    },
    "/v1/auth/sessions/revoke": {
      post: {
        operationId: "revokeWebSessions", summary: "Revoke one session or sign out everywhere",
        security: [{ webSession: [] }], requestBody: jsonContent("RevokeSession"),
        responses: { "200": { description: "Sessions revoked" }, "404": jsonResponse("ErrorResponse"), ...errorResponses }
      }
    },
    "/v1/auth/magic-link/request": {
      post: {
        operationId: "requestMagicLink",
        summary: "Email a browser-bound sign-in link",
        requestBody: jsonContent("MagicLinkRequest"),
        responses: { "202": { description: "Sign-in email queued" }, "429": jsonResponse("ErrorResponse"),
          "503": jsonResponse("ErrorResponse"), ...errorResponses }
      }
    },
    "/v1/auth/magic-link/consume": {
      post: {
        operationId: "consumeMagicLink",
        summary: "Consume a single-use magic link token",
        requestBody: jsonContent("ConsumeTokenRequest"),
        responses: {
          "200": jsonResponse("ConsumeTokenResponse"),
          "503": jsonResponse("ErrorResponse"),
          ...errorResponses
        }
      }
    },
    "/v1/repos/{repoId}/branches/{branch}/push/intent": {
      post: {
        operationId: "createPushIntent",
        summary: "Serialize and validate a branch push intent",
        security: [{ bearerAuth: [] }],
        requestBody: jsonContent("PushIntentRequest"),
        responses: {
          "200": jsonResponse("PushIntentResponse"),
          ...errorResponses
        }
      }
    },
    "/v1/repos/{repoId}/branches/{branch}/push/commit": {
      post: {
        operationId: "commitBranchPush",
        summary: "Finalize an encrypted snapshot push after blob upload",
        security: [{ bearerAuth: [] }],
        requestBody: jsonContent("PushCommitRequest"),
        responses: {
          "200": jsonResponse("PushCommitResponse"),
          ...errorResponses
        }
      }
    },
    "/v1/repos/{repoId}/branches/{branch}/pull": {
      post: {
        operationId: "pullBranchSnapshot",
        summary: "Read the latest encrypted snapshot metadata for a branch",
        security: [{ bearerAuth: [] }],
        requestBody: jsonContent("PullRequest"),
        responses: {
          "200": jsonResponse("PullResponse"),
          ...errorResponses
        }
      }
    },
    "/v1/repos/{repoId}/branches/{branch}/blobs/{commitId}": {
      get: {
        operationId: "downloadBranchSnapshotBlob",
        summary: "Download current encrypted snapshot bytes for a branch commit",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "repoId",
            in: "path",
            required: true,
            schema: { $ref: "#/components/schemas/OpaqueId" }
          },
          {
            name: "branch",
            in: "path",
            required: true,
            schema: { type: "string", minLength: 1 }
          },
          {
            name: "commitId",
            in: "path",
            required: true,
            schema: { $ref: "#/components/schemas/OpaqueId" }
          }
        ],
        responses: {
          "200": {
            description: "Encrypted snapshot bytes",
            headers: {
              "x-wenvy-commit-id": {
                schema: { $ref: "#/components/schemas/OpaqueId" }
              },
              "x-ciphertext-sha256": {
                schema: { $ref: "#/components/schemas/Sha256Hex" }
              },
              "x-ciphertext-size": {
                schema: { type: "integer", minimum: 0 }
              },
              "x-repo-key-version": {
                schema: { type: "integer", minimum: 1 }
              }
            },
            content: {
              "application/octet-stream": {
                schema: {
                  type: "string",
                  format: "binary"
                }
              }
            }
          },
          ...errorResponses
        }
      }
    },
    "/v1/blobs/{commitId}": {
      put: {
        operationId: "uploadSnapshotBlob",
        summary: "Upload encrypted snapshot bytes to R2",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "commitId",
            in: "path",
            required: true,
            schema: { $ref: "#/components/schemas/OpaqueId" }
          },
          {
            name: "x-wenvy-repo-id",
            in: "header",
            required: true,
            schema: { $ref: "#/components/schemas/OpaqueId" }
          },
          {
            name: "x-wenvy-branch",
            in: "header",
            required: true,
            schema: { type: "string", minLength: 1 }
          },
          {
            name: "x-ciphertext-sha256",
            in: "header",
            required: true,
            schema: { $ref: "#/components/schemas/Sha256Hex" }
          }
        ],
        responses: {
          "200": jsonResponse("BlobUploadResponse"),
          ...errorResponses
        }
      }
    },
    "/v1/service-accounts/authorize": {
      post: {
        operationId: "authorizeServiceAccount",
        summary: "Evaluate service account operation authorization",
        requestBody: jsonContent("ServiceAccountAuthorizeRequest"),
        responses: {
          "200": jsonResponse("AuthorizationDecision"),
          ...errorResponses
        }
      }
    },
    "/v1/envelopes/validate": {
      post: {
        operationId: "validateEnvelope",
        summary: "Validate encrypted envelope metadata boundary",
        requestBody: jsonContent("EnvelopeValidationRequest"),
        responses: {
          "200": jsonResponse("EnvelopeValidationResponse"),
          ...errorResponses
        }
      }
    },
    "/v1/rotations": {
      post: {
        operationId: "startRotation",
        summary: "Queue a checkpointed key rotation workflow",
        security: [{ bearerAuth: [] }],
        requestBody: jsonContent("RotationRequest"),
        responses: {
          "200": jsonResponse("RotationResponse"),
          ...errorResponses
        }
      }
    },
    "/webhooks/github": {
      post: {
        operationId: "receiveGithubWebhook",
        summary: "Receive signed GitHub App webhook",
        security: [{ githubWebhookSignature: [] }],
        responses: {
          "200": jsonResponse("GithubWebhookResponse"),
          "202": jsonResponse("GithubWebhookResponse"),
          ...errorResponses
        }
      }
    }
  }
} satisfies OpenApiDocument;
