import { Devices } from "./Devices";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { dashboardApiBaseUrl } from "../api-client";

interface AccountInfo {
  email: string;
  current: string;
  sessions: { id: string; userAgent: string; createdAt: string; expiresAt: string }[];
}

async function request(path: string, body?: Record<string, string>) {
  const response = await fetch(dashboardApiBaseUrl() + "/v1/auth/" + path, {
    credentials: "include", cache: "no-store",
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {})
  });
  if (response.status === 401) return null;
  if (response.status === 503 && path === "magic-link/consume") {
    throw new Error("Sign-in is temporarily unavailable. Open the same email link again in this browser.");
  }
  if (response.status === 429) throw new Error("Too many requests. Try again in ten minutes.");
  if (!response.ok) throw new Error(path === "magic-link/consume"
    ? "This link is invalid or expired. Request a new one in this browser."
    : "The request failed. Check your connection and try again.");
  return response.json();
}

function AcceptInvitation() {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  async function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const token = String(new FormData(form).get("token")).trim();
    setPending(true);
    try {
      const response = await fetch(dashboardApiBaseUrl() + "/v1/manage/invitations/accept", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token })
      });
      if (response.ok) form.reset();
      setMessage(response.ok ? "Invitation accepted." : "Check the code, its expiry and your signed-in email.");
    } catch {
      setMessage("Could not reach Wenvy. Please try again.");
    } finally {
      setPending(false);
    }
  }
  return (
    <form onSubmit={accept} className="sync email-form">
      <label className="field">
        <span>Invitation code</span>
        <input type="password" autoComplete="off" name="token" required disabled={pending} />
      </label>
      <button className="sync__button" disabled={pending}>Accept invitation</button>
      {message && <p role="status">{message}</p>}
    </form>
  );
}

export function Account({ onSession, onSignIn }: {
  onSession: (id: string | null) => void;
  onSignIn: () => void;
}) {
  const [account, setAccount] = useState<AccountInfo | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const refresh = useCallback(async (action?: string, body?: Record<string, string>) => {
    const id = ++generation.current;
    const isCurrent = () => mounted.current && id === generation.current;
    if (action) setBusy(true);
    setError("");
    try {
      const result = action ? await request(action, body ?? {}) : undefined;
      if (!isCurrent()) return;
      if (action === "sessions/revoke" && (result === null || result?.signedOut === true)) {
        setAccount(null);
        setWaiting(false);
        onSession(null);
        return;
      }
      if (action === "magic-link/consume" && result?.status === "consumed") {
        onSignIn();
      }
      if (action === "magic-link/request") {
        setWaiting(true);
        return;
      }
      const current: AccountInfo | null = await request("sessions");
      if (!isCurrent()) return;
      onSession(current?.current ?? null);
      setAccount(current);
      if (current || action) setWaiting(false);
    } catch (err) {
      if (!isCurrent()) return;
      setError(err instanceof Error ? err.message : "Unable to check your session.");
    } finally {
      if (isCurrent()) setBusy(false);
    }
  }, [onSession, onSignIn]);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const token = new URLSearchParams(location.hash.slice(1)).get("login");
    if (token) {
      history.replaceState(null, "", location.pathname + location.search);
      void refresh("magic-link/consume", { token });
    } else {
      void refresh();
    }
  }, [refresh]);

  useEffect(() => {
    if (busy) return;
    const check = () => { if (!document.hidden) void refresh(); };
    window.addEventListener("focus", check);
    const timer = window.setInterval(check, 60000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [refresh, busy]);

  function signIn(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void refresh("magic-link/request", { email: String(new FormData(e.currentTarget).get("email")) });
  }
  const revoke = (target: string) => void refresh("sessions/revoke", { target });

  return (
    <div className="account">
      <div className="vhead">
        <h1>{account ? "Account" : "Sign in to Wenvy"}</h1>
        <p>{account?.email ?? "Use your email to manage browser sessions and CLI devices. In your terminal, use wenvy login for personal access or a service token for CI."}</p>
      </div>
      {error && <p role="alert" className="sync__error">{error}</p>}
      {busy && <p role="status" className="sync__note">Checking your session…</p>}
      {account && <AcceptInvitation key={account.current} />}
      {account && <Devices key={"devices-" + account.current} />}
      {account ? (
        <section className="sync">
          <div className="sync__head">
            <h2 className="sect">Active sessions</h2>
            <button className="chip" disabled={busy} onClick={() => revoke("all")}>Sign out everywhere</button>
          </div>
          {account.sessions.map(session => (
            <div key={session.id} className="device">
              <div>
                <b>{session.id === account.current ? "This browser" : "Other browser"}</b>
                <p>{session.userAgent}</p>
                <p>Signed in {new Date(session.createdAt).toLocaleString()} · Expires {new Date(session.expiresAt).toLocaleString()}</p>
              </div>
              <button className="chip" disabled={busy} onClick={() => revoke(session.id)}>
                {session.id === account.current ? "Sign out" : "Revoke"}
              </button>
            </div>
          ))}
        </section>
      ) : waiting ? (
        <div className="sync sync__head">
          <p role="status">Check your email. Open the link in this browser within ten minutes.</p>
          <button className="chip" disabled={busy} onClick={() => void refresh("magic-link/cancel")}>Cancel</button>
        </div>
      ) : (
        <form onSubmit={signIn} className="sync email-form">
          <label className="field">
            <span>Email address</span>
            <input required type="email" name="email" autoComplete="email" maxLength={254} disabled={busy} />
          </label>
          <button className="sync__button" disabled={busy}>Send sign-in link</button>
        </form>
      )}
    </div>
  );
}
