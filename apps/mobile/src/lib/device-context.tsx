// Pairing/connection state for the capture glasses and both haptic gloves.
// The one app-wide GlassesSession and the two per-side GloveSessions
// (left/right -- see PROTOCOL.md's own left/right update) all live here,
// shared via context so every screen talks to the exact same live
// connections.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { GlassesSession, type SessionState } from "./glasses/glasses-session";
import { GloveSession, type GloveSessionState } from "./gloves/glove-session";
import type { GloveSide } from "./gloves/protocol";

export type ConnectionStatus = "disconnected" | "connecting" | "connected";

// Collapses GlassesSession's state machine to the 3-value status the rest
// of the app understands -- "starting_wifi"/"recording"/"stopping" all
// still read as "connected", not just "ble_ready".
function toConnectionStatus(state: SessionState): ConnectionStatus {
  switch (state) {
    case "connecting_ble":
      return "connecting";
    case "ble_ready":
    case "starting_wifi":
    case "recording":
    case "testing":
    case "stopping":
      return "connected";
    case "idle":
    case "ble_disconnected":
    default:
      return "disconnected";
  }
}

// Same collapse, for GloveSession's own (differently-named) states.
function gloveToConnectionStatus(state: GloveSessionState): ConnectionStatus {
  switch (state) {
    case "connecting_ble":
      return "connecting";
    case "ble_ready":
    case "starting_wifi":
    case "streaming":
    case "testing":
    case "stopping":
      return "connected";
    case "idle":
    case "ble_disconnected":
    default:
      return "disconnected";
  }
}

// One glove's wiring (state + connect-error text), parameterized by side so
// it's written once instead of twice -- the two gloves are otherwise
// completely independent (separate BLE connections, separate Wi-Fi joins),
// never sharing state the way a single old "gloves" field used to imply.
function useGloveConnection(side: GloveSide) {
  const [session] = useState(() => new GloveSession(side));
  const [status, setStatus] = useState<ConnectionStatus>("disconnected");
  const [error, setError] = useState<string | null>(null);
  const label = side === "left" ? "left glove" : "right glove";

  useEffect(() => {
    session.start();

    const unsubState = session.on("state", ({ state }) => {
      setStatus(gloveToConnectionStatus(state));
      if (state === "ble_ready") setError(null);
    });
    const unsubConnectError = session.on("bleConnectError", ({ notFound }) => {
      setError(
        notFound
          ? `Couldn't find the ${label}. Bring it closer.`
          : `Couldn't connect. Please try again.`
      );
    });

    return () => {
      unsubState();
      unsubConnectError();
      session.destroy();
    };
  }, [session, side, label]);

  function connect() {
    setError(null);
    session.connectBleManually().catch(() => undefined);
  }

  function disconnect() {
    session.disconnectBleManually().catch(() => undefined);
  }

  return { session, status, error, connect, disconnect };
}

interface DeviceState {
  glasses: ConnectionStatus;
  glasses_battery: number | null;
  glasses_error: string | null;
  leftGlove: ConnectionStatus;
  leftGlove_error: string | null;
  rightGlove: ConnectionStatus;
  rightGlove_error: string | null;
  // Convenience for screens that only care "is any glove connected at
  // all", not which one -- "connected" once either side is, "connecting"
  // while either is and neither is connected yet, else "disconnected".
  gloves: ConnectionStatus;
  connectGlasses: () => void;
  connectGlove: (side: GloveSide) => void;
  disconnect: (device: "glasses" | "left-glove" | "right-glove") => void;
  /** Epoch ms of the user's last own Disconnect for a device (0 if never). */
  lastManualDisconnectAt: (device: "glasses" | "left-glove" | "right-glove") => number;
  // Last-resort recovery when a connect keeps timing out even though the
  // board shows up in a scan -- see GlassesSession.resetBleManually's own
  // comment. Resolves/rejects so the UI can show whether it actually ran.
  resetBle: (device: "glasses" | "left-glove" | "right-glove") => Promise<void>;
  glassesSession: GlassesSession;
  leftGloveSession: GloveSession;
  rightGloveSession: GloveSession;
}

const DeviceContext = createContext<DeviceState | null>(null);

export function DeviceProvider({ children }: { children: ReactNode }) {
  const [glassesSession] = useState(() => new GlassesSession());

  const [glasses, setGlasses] = useState<ConnectionStatus>("disconnected");
  const [glassesBattery, setGlassesBattery] = useState<number | null>(null);
  const [glassesError, setGlassesError] = useState<string | null>(null);

  useEffect(() => {
    // Starts the TCP listeners only -- no auto BLE connect.
    const session = glassesSession;
    session.start();

    const unsubState = session.on("state", ({ state }) => {
      setGlasses(toConnectionStatus(state));
      if (state === "ble_ready") setGlassesError(null);
    });
    const unsubStatus = session.link.on("status", (status) => {
      setGlassesBattery(status.battery.left?.pct ?? null);
    });
    const unsubConnectError = session.on("bleConnectError", ({ notFound }) => {
      setGlassesError(
        notFound
          ? "Couldn't find the glasses. Bring them closer."
          : "Couldn't connect. Please try again."
      );
    });

    return () => {
      unsubState();
      unsubStatus();
      unsubConnectError();
      session.destroy();
    };
  }, [glassesSession]);

  const left = useGloveConnection("left");
  const right = useGloveConnection("right");

  const gloves: ConnectionStatus =
    left.status === "connected" || right.status === "connected"
      ? "connected"
      : left.status === "connecting" || right.status === "connecting"
        ? "connecting"
        : "disconnected";

  function connectGlasses() {
    setGlassesError(null);
    glassesSession.connectBleManually().catch(() => undefined);
  }

  function connectGlove(side: GloveSide) {
    (side === "left" ? left : right).connect();
  }

  // When the user last disconnected each device themselves (so that isn't reported as a dropout).
  const manualDisconnects = useRef<Record<string, number>>({});
  function disconnect(device: "glasses" | "left-glove" | "right-glove") {
    manualDisconnects.current[device] = Date.now();
    if (device === "glasses") glassesSession.disconnectBleManually().catch(() => undefined);
    if (device === "left-glove") left.disconnect();
    if (device === "right-glove") right.disconnect();
  }

  async function resetBle(device: "glasses" | "left-glove" | "right-glove") {
    if (device === "glasses") await glassesSession.resetBleManually();
    else await (device === "left-glove" ? left.session : right.session).resetBleManually();
  }

  return (
    <DeviceContext.Provider
      value={{
        glasses,
        glasses_battery: glassesBattery,
        glasses_error: glassesError,
        leftGlove: left.status,
        leftGlove_error: left.error,
        rightGlove: right.status,
        rightGlove_error: right.error,
        gloves,
        connectGlasses,
        connectGlove,
        disconnect,
        lastManualDisconnectAt: (device: "glasses" | "left-glove" | "right-glove") => manualDisconnects.current[device] ?? 0,
        resetBle,
        glassesSession,
        leftGloveSession: left.session,
        rightGloveSession: right.session,
      }}
    >
      {children}
    </DeviceContext.Provider>
  );
}

export function useDevices(): DeviceState {
  const ctx = useContext(DeviceContext);
  if (!ctx) throw new Error("useDevices must be used within DeviceProvider");
  return ctx;
}
