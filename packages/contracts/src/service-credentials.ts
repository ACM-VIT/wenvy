import { z } from "zod";
import { branchName, createOrganization, organizationScope, repositoryScope } from "./management.js";

const storedId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u);
const lifetimeSeconds = z.number().int().min(60).max(90 * 24 * 60 * 60);
const branchPattern = z.string().max(130).refine(pattern =>
  pattern === "*" || branchName.safeParse(pattern.endsWith("/*") ? pattern.slice(0, -2) : pattern).success,
  "Use an exact branch name, a prefix followed by /*, or *");
export const createServiceAccount = organizationScope.extend({ name: createOrganization.shape.name });
export const serviceAccountScope = organizationScope.extend({ accountId: storedId });
export const setServiceAccountStatus = serviceAccountScope.extend({ status: z.enum(["active", "suspended"]) });
export const issueServiceToken = serviceAccountScope.extend({
  repoId: repositoryScope.shape.repoId,
  branches: z.array(branchPattern).min(1).max(50),
  capabilities: z.enum(["pull-only", "push-and-pull"]),
  lifetimeSeconds
});
export const serviceTokenScope = serviceAccountScope.extend({ tokenId: storedId });
export const rotateServiceToken = serviceTokenScope.extend({ lifetimeSeconds });
