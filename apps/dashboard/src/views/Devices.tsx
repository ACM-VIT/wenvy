import { useEffect, useState, type FormEvent } from "react";
import { dashboardApiBaseUrl } from "../api-client";

interface Device {
  label: string;
  fingerprint: string;
  revokedAt: string | null;
}

async function request(path: string, data?: object) {
  const response = await fetch(dashboardApiBaseUrl() + "/v1/manage/devices" + path, {
    credentials: "include", cache: "no-store",
    ...(data && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) })
  });
  if (!response.ok) throw new Error("Device request failed");
  return response.json();
}

export function Devices() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [code, setCode] = useState("");
  const [fingerprint, setFingerprint] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    request("").then(result => { if (active) setDevices(result.devices); })
      .catch(() => { if (active) setMessage("Unable to load devices."); });
    return () => { active = false; };
  }, []);

  function reset() {
    setCode("");
    setFingerprint("");
  }

  async function pair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    setPending(true);
    try {
      if (!fingerprint) {
        const preview = await request("/preview", { code });
        setFingerprint(preview.fingerprint);
      } else {
        const label = String(new FormData(event.currentTarget).get("label")).trim();
        await request("", { code, fingerprint, label });
        setDevices(current => [...current, { label, fingerprint, revokedAt: null }]);
        reset();
        setMessage("Device registered. Run wenvy login in your terminal.");
      }
    } catch {
      reset();
      setMessage("Could not pair this device. Use a fresh code, a unique key and a valid label.");
    } finally {
      setPending(false);
    }
  }

  async function revoke(device: Device) {
    if (!window.confirm("Permanently revoke " + device.label + " and end its CLI sessions?")) return;
    setPending(true);
    try {
      await request("/revoke", { fingerprint: device.fingerprint });
      setDevices(current => current.map(item => item === device ? { ...item, revokedAt: new Date().toISOString() } : item));
      setMessage("Device revoked.");
    } catch {
      setMessage("Could not revoke this device. Refresh your account and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="sync">
      <h2 className="sect">CLI devices</h2>
      <p className="sync__note">Run <code>wenvy keys add</code> on your device. Only pair a key you control.</p>
      <form className="email-form" onSubmit={pair}>
        {!fingerprint ? (
          <>
            <label className="field">
              <span>Pairing code</span>
              <input required type="password" autoComplete="off" disabled={pending} value={code}
                onChange={event => setCode(event.target.value.trim())} />
            </label>
            <button className="sync__button" disabled={pending}>Check fingerprint</button>
          </>
        ) : (
          <>
            <p className="device-fingerprint">Confirm only if your terminal shows <code>{fingerprint}</code></p>
            <label className="field">
              <span>Device label</span>
              <input required name="label" maxLength={64} placeholder="Work laptop" disabled={pending} />
            </label>
            <button className="sync__button" disabled={pending}>Confirm fingerprint</button>
            <button type="button" className="chip" disabled={pending} onClick={reset}>Cancel pairing</button>
          </>
        )}
      </form>
      {message && <p role="status" className="sync__note">{message}</p>}
      {devices.map(device => (
        <div className="device" key={device.fingerprint}>
          <div>
            <b>{device.label}</b>
            <p>{device.fingerprint}</p>
          </div>
          {device.revokedAt ? <span>Revoked</span> :
            <button className="chip" disabled={pending} onClick={() => void revoke(device)}>Revoke device</button>}
        </div>
      ))}
    </section>
  );
}
