import { z } from "zod";
import type { WorkerEnv } from "../worker-env.js";

const messageSchema = z.object({
  kind: z.literal("invitation").optional(),
  deliveryId: z.string().uuid(),
  email: z.string().email(),
  token: z.string().regex(/^[a-f0-9]{64}$/u),
  origin: z.enum(["https://dash.wenvy.dev", "http://127.0.0.1:4322", "http://localhost:4322"]),
  expiresAt: z.string().datetime()
});

async function deliver(env: WorkerEnv, message: z.infer<typeof messageSchema>): Promise<number> {
  const local = env.LOCAL_MAIL_SINK === "true";
  if (local !== message.origin.startsWith("http:")) return 400;
  const headers = new Headers({ "Content-Type": "application/json", "Idempotency-Key": message.deliveryId });
  if (!local) {
    if (!env.RESEND_API_KEY || !env.LOGIN_FROM) return 503;
    headers.set("Authorization", "Bearer " + env.RESEND_API_KEY);
  }
  const response = await fetch(local ? "http://127.0.0.1:8025/emails" : "https://api.resend.com/emails", {
    method: "POST", headers, redirect: "manual", signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      from: local ? "test@example.test" : env.LOGIN_FROM,
      to: [message.email],
      subject: message.kind === "invitation" ? "Your Wenvy invitation" : "Sign in to Wenvy",
      text: message.kind === "invitation"
        ? "Sign in with this address at " + message.origin +
          " and enter this invitation code under Account before " + message.expiresAt + ".\n\n" + message.token
        : "Open this link in the browser where you requested it within ten minutes.\n\n" +
        message.origin + "/#login=" + message.token
    })
  });
  await response.body?.cancel();
  return response.status;
}

export async function sendLoginMail(batch: MessageBatch<unknown>, env: WorkerEnv) {
  for (const message of batch.messages) {
    const parsed = messageSchema.safeParse(message.body);
    const status = !parsed.success ? 400 : Date.parse(parsed.data.expiresAt) <= Date.now() ? 410 :
      await deliver(env, parsed.data).catch(() => 503);
    if (status >= 200 && status < 300) {
      message.ack();
    } else if ((status >= 500 || [408, 409, 429].includes(status)) && message.attempts < 4) {
      message.retry({ delaySeconds: 15 * message.attempts });
    } else {
      // Never include the provider response, request body, recipient or link.
      console.error("mail.delivery.failed", { messageId: message.id, status });
      message.ack();
    }
  }
}
