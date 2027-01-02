"use client";

import {
  pushStaffDeviceStatus,
  pushSubscribeStaffDevice,
  pushUnsubscribeStaffDevice,
} from "@barrelsgd/api-client";
import { Switch } from "@barrelsgd/ui/components/ui/switch";
import { useEffect, useState } from "react";
import { failureText } from "@/lib/page-account";

const blocked =
  "Blocked. Allow notifications for this site in your browser settings, then reload.";
const worker = "/staff-alerts.js";
const appleMobile = /iPhone|iPad|iPod/u;

function limitation() {
  if (
    (appleMobile.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) &&
    !(
      window.matchMedia("(display-mode: standalone)").matches ||
      ("standalone" in navigator && navigator.standalone)
    )
  ) {
    return "In Safari, choose Share, then Add to Home Screen. Open the app from there to enable alerts.";
  }
  if (
    !(
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window
    )
  ) {
    return "This browser does not support alerts.";
  }
  return Notification.permission === "denied" ? blocked : "";
}

async function current() {
  if (Notification.permission !== "granted") return false;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return false;
  const state = await pushStaffDeviceStatus({
    body: { endpoint: subscription.endpoint },
  }).unwrap();
  return state.enabled;
}

export function RestoreDeviceAlerts() {
  useEffect(() => {
    if (
      "Notification" in window &&
      "serviceWorker" in navigator &&
      "PushManager" in window
    ) {
      // A network failure here leaves the choice intact. Settings checks again.
      current().catch(() => false);
    }
  }, []);
  return null;
}

async function change(enabled: boolean, key: string) {
  if (!enabled) {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    if (subscription) {
      await pushUnsubscribeStaffDevice({
        body: { endpoint: subscription.endpoint },
      }).unwrap();
      await subscription.unsubscribe();
    }
    return;
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error("Permission not granted");
  }
  await navigator.serviceWorker.register(worker);
  const { pushManager } = await navigator.serviceWorker.ready;
  // An off browser may still hold a subscription created with an older key.
  const previous = await pushManager.getSubscription();
  await previous?.unsubscribe();
  const subscription = await pushManager.subscribe({
    applicationServerKey: key,
    userVisibleOnly: true,
  });
  const keys = subscription.toJSON().keys;
  if (!(keys?.p256dh && keys.auth))
    throw new Error("Missing subscription keys");
  await pushSubscribeStaffDevice({
    body: {
      endpoint: subscription.endpoint,
      keys: { auth: keys.auth, p256dh: keys.p256dh },
    },
  }).unwrap();
}

export function DeviceAlerts({ publicKey }: { publicKey: string }) {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(true);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const unavailable = limitation();
    if (unavailable) {
      setReason(unavailable);
      setBusy(false);
      return;
    }
    let active = true;
    current()
      .then((value) => {
        if (active) setEnabled(value);
      })
      .catch(() => {
        if (active) setReason("Could not check alerts. Reload to try again.");
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, []);
  async function toggle(value: boolean) {
    setBusy(true);
    setError("");
    try {
      await change(value, publicKey);
      setEnabled(value);
    } catch (cause) {
      if (Notification.permission === "denied") setReason(blocked);
      else
        setError(
          failureText(
            cause,
            "Could not change alerts. Check browser permissions and try again."
          )
        );
    } finally {
      setBusy(false);
    }
  }
  const state = enabled ? "On" : "Off";
  return (
    <div className="flex flex-col gap-1 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">Alerts on this device</span>
        <Switch
          aria-describedby="alerts-state"
          aria-label="Alerts on this device"
          checked={enabled}
          disabled={busy || Boolean(reason)}
          onCheckedChange={toggle}
        />
      </div>
      <p className="text-muted-foreground" id="alerts-state" role="status">
        {reason || (busy ? "Checking…" : state)} {error}
      </p>
      <p className="text-muted-foreground">
        When on, you get urgent alerts and the events you choose under Push.
        Alerts arrive while you’re signed in, even with the page closed. They
        stop when you sign out or your sign-in ends.
      </p>
    </div>
  );
}
