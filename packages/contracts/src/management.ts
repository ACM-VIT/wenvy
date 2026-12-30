import { z } from "zod";
import { dataRoleSchema } from "./http-contracts.js";

const uuid = z.string().uuid();
export const organizationScope = z.strictObject({ organizationId: uuid });
export const memberScope = organizationScope.extend({ teamId: uuid.optional() });
export const createOrganization = z.strictObject({
  name: z.string().trim().min(1).max(100).regex(/^[^\p{Cc}]+$/u),
  slug: z.string().max(63).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/u)
});
export const createTeam = createOrganization.extend(organizationScope.shape);

const orgRole = organizationScope.extend({ role: z.enum(["member", "admin", "owner"]) });
const teamRole = organizationScope.extend({ teamId: uuid, role: dataRoleSchema.exclude(["none"]) });
const recipient = { email: z.string().trim().max(254).email().toLowerCase() };
export const issueInvitation = z.union([orgRole.extend(recipient), teamRole.extend(recipient)]);
export const changeRole = z.union([orgRole.extend({ userId: uuid }), teamRole.extend({ userId: uuid })]);
export const cancelInvitation = organizationScope.extend({ invitationId: uuid });

export const teamScope = organizationScope.extend({ teamId: uuid });
export const repositoryScope = teamScope.extend({ repoId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u) });
export const createRepository = teamScope.extend({ name: createOrganization.shape.slug });
export const renameRepository = repositoryScope.extend({ name: createOrganization.shape.slug });
export const branchName = z.string().max(128)
  .regex(/^(?!.*\.\.)(?!.*[./]$)[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/u);
export const createBranch = repositoryScope.extend({ name: branchName });
