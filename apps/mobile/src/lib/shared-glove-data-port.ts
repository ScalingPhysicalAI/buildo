// Both gloves' data channels hardcode the same TCP port -- 5008 -- per
// PROTOCOL.md, same as shared-command-port.ts's own reasoning for 5010: one
// `listen()` call per port, shared by whichever gloves are actually
// connected, instead of each GloveLink binding its own server and the
// second one failing outright.
//
// Unlike the command port, a data connection's own bytes are fixed-size
// binary (§4) -- there's no JSON `device`/`side` field to sniff here to
// know which glove it belongs to. Per the device team's own guidance: pair
// a data connection with its glove by remote IP, using whatever side a
// hello for that same IP already reported on the command port (see
// shared-command-port.ts's call into noteGloveIp()). The two connections
// (5010 and 5008) aren't guaranteed to arrive in any particular order, so a
// data connection whose IP isn't known yet is held, not dropped, until a
// matching hello resolves it.
import TcpSocket from "react-native-tcp-socket";

import type { GloveSide } from "./gloves/protocol";

export const GLOVE_DATA_PORT = 5008;

type TcpSocketInstance = InstanceType<typeof TcpSocket.Socket>;
export type GloveDataConnectionHandler = (socket: TcpSocketInstance) => void;

class SharedGloveDataPort {
  private server: InstanceType<typeof TcpSocket.Server> | null = null;
  private handlers = new Map<GloveSide, GloveDataConnectionHandler>();
  private ipToSide = new Map<string, GloveSide>();
  private pending: { socket: TcpSocketInstance; ip: string }[] = [];
  private onLog: ((line: string) => void) | null = null;

  register(side: GloveSide, handler: GloveDataConnectionHandler, log?: (line: string) => void): () => void {
    this.handlers.set(side, handler);
    if (log) this.onLog = log;
    this.ensureListening();
    this.flushPending();
    return () => {
      if (this.handlers.get(side) === handler) this.handlers.delete(side);
      if (this.handlers.size === 0) this.stopListening();
    };
  }

  // Called by shared-command-port.ts the moment a glove's hello identifies
  // which side a given IP is -- lets a data connection that arrived first
  // (order between the two ports isn't guaranteed) resolve the instant
  // this arrives, instead of sitting in `pending` indefinitely.
  noteGloveIp(ip: string, side: GloveSide) {
    this.ipToSide.set(ip, side);
    this.flushPending();
  }

  private log(line: string) {
    this.onLog?.(`shared glove data port: ${line}`);
  }

  private ensureListening() {
    if (this.server) return;
    this.server = TcpSocket.createServer((socket) => this.handleConnection(socket));
    this.server.listen({ port: GLOVE_DATA_PORT, host: "0.0.0.0", reuseAddress: true });
    this.log(`listening on ${GLOVE_DATA_PORT}`);
  }

  private stopListening() {
    this.server?.close();
    this.server = null;
    this.ipToSide.clear();
    for (const p of this.pending) p.socket.destroy();
    this.pending = [];
    this.log("stopped listening (no registered gloves left)");
  }

  private handleConnection(socket: TcpSocketInstance) {
    const ip = socket.remoteAddress;
    const side = ip ? this.ipToSide.get(ip) : undefined;
    const handler = side ? this.handlers.get(side) : undefined;
    if (handler) {
      handler(socket);
      return;
    }
    // Unknown IP (no hello seen for it yet) or a known side with no
    // handler registered for it yet -- hold the raw socket rather than
    // dropping it; flushPending() will route it once noteGloveIp() (or a
    // new register()) resolves it.
    this.pending.push({ socket, ip: ip ?? "" });
    socket.on("close", () => {
      this.pending = this.pending.filter((p) => p.socket !== socket);
    });
  }

  private flushPending() {
    this.pending = this.pending.filter((p) => {
      const side = this.ipToSide.get(p.ip);
      const handler = side ? this.handlers.get(side) : undefined;
      if (!handler) return true; // still pending
      handler(p.socket);
      return false; // routed, drop from the pending list
    });
  }
}

export const sharedGloveDataPort = new SharedGloveDataPort();
