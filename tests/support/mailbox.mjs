// A loopback-only, in-memory recipient for disposable local sign-in tests.
import { createServer } from "node:http";

export function createMailbox() {
  const messages = new Map();
  return createServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/emails" && req.headers["idempotency-key"]) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      try {
        const message = JSON.parse(Buffer.concat(chunks).toString());
        const key = req.headers["idempotency-key"];
        if (!messages.has(key)) messages.set(key, message);
        return res.end("{}");
      } catch {
        res.statusCode = 400;
        return res.end();
      }
    }
    if (req.method === "GET" && req.url === "/emails" && req.headers["x-test-mailbox"] === "local") {
      res.setHeader("Cache-Control", "no-store");
      return res.end(JSON.stringify([...messages.values()]));
    }
    res.statusCode = 404;
    res.end();
  });
}
