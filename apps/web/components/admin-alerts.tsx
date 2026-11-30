"use client";

/** Admin portal: phone/computer notifications when something needs an admin. */
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { currentPush, disablePush, enablePush, needsHomeScreen, syncPush, type PushTest } from "@/lib/team-chat";

interface AlertType {
  key: string;
  title: string;
  hint: string;
  urgent: boolean;
  enabled: boolean;
}

export function AdminAlerts() {
  const [data, setData] = useState<{ on: boolean; pushAvailable: boolean; types: AlertType[] } | null>(null);
  const [device, setDevice] = useState<"unknown" | "on" | "off">("unknown");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<{ on: boolean; pushAvailable: boolean; types: AlertType[] }>("/admin/alerts")
      .then(setData)
      .catch(() => setData(null));
    void currentPush().then((s) => setDevice(s ? "on" : "off"));
    void syncPush();
  }, []);

  if (!data || !data.types.length) return null;

  async function toggleDevice() {
    setBusy(true);
    try {
      if (device === "on") {
        await disablePush();
        setDevice("off");
        setNote("Notifications are off for this device.");
      } else {
        const r = await enablePush();
        setNote(r.message);
        if (r.ok) setDevice("on");
      }
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Couldn't change notifications.");
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    try {
      const r = await api.post<PushTest>("/push/test");
      setNote(r.devices ? `Sent to ${r.sent} ${r.sent === 1 ? "device" : "devices"}.` : "No devices are signed up yet. Tap Turn on first.");
    } finally {
      setBusy(false);
    }
  }

  async function setType(t: AlertType, enabled: boolean) {
    setData((d) => d && { ...d, types: d.types.map((x) => (x.key === t.key ? { ...x, enabled } : x)) });
    await api.put(`/admin/alerts/${t.key}`, { enabled }).catch(() => {
      setData((d) => d && { ...d, types: d.types.map((x) => (x.key === t.key ? { ...x, enabled: !enabled } : x)) });
    });
  }

  return (
    <section className="portal-group admin-alerts" aria-labelledby="alerts-title">
      <h3 id="alerts-title">Phone alerts</h3>
      <div className="card">
        {!data.on && <p className="tc-note">Admin alerts are turned off for the league (Release switches → r6.admin_alerts). Your choices below are saved for when they're on.</p>}
        {needsHomeScreen() && device !== "on" && (
          <p className="tc-note">
            On iPhone, tap <strong>Share</strong> then <strong>Add to Home Screen</strong>, and open NFFL from your Home Screen to turn on notifications.
          </p>
        )}
        <div className="tc-setting" style={{ borderTop: 0, paddingTop: 0 }}>
          <span>
            <strong>This device</strong>
            <br />
            <span className="muted">{device === "on" ? "Alerts come to this phone or computer." : "Get a notification when something needs you, like a new registration to review."}</span>
          </span>
          <button type="button" className={`btn small ${device === "on" ? "ghost" : ""}`} disabled={busy || device === "unknown" || !data.pushAvailable} onClick={() => void toggleDevice()}>
            {device === "on" ? "Turn off" : "Turn on"}
          </button>
        </div>
        {device === "on" && (
          <button type="button" className="tc-link" disabled={busy} onClick={() => void test()}>
            Send a test notification
          </button>
        )}
        {note && <p className="muted">{note}</p>}
        <fieldset className="alert-types">
          <legend>Notify me about</legend>
          {data.types.map((t) => (
            <label key={t.key} className="alert-type">
              <input type="checkbox" checked={t.enabled} onChange={(e) => void setType(t, e.target.checked)} />
              <span>
                <strong>{t.title}</strong>
                <span className="muted">{t.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <p className="muted" style={{ marginBottom: 0 }}>
          Several in a row update one notification instead of buzzing each time. Quiet overnight (on any team page) also covers these, except payment problems.
        </p>
      </div>
    </section>
  );
}
