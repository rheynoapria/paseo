// ENLABS: in a browser, the daemon that serves the web UI adds hosts. Another daemon refuses a WebSocket whose Origin
// it doesn't know (the browser only sees "Transport closed (code 1006)"), while a daemon-to-daemon link has no Origin,
// keeps the password off the device and shows the host on every device.
import type { HostAdd, HostDirectory, HostSummary, HostUpdate } from "@getpaseo/protocol/hosts";
import {
  normalizeLoopbackToLocalhost,
  parseHostPort,
  serializeConnectionUriForStorage,
} from "@getpaseo/protocol/daemon-endpoints";
import { DaemonConnectionTestError } from "@/utils/test-daemon-connection";

export interface HostGateway {
  listHosts(): Promise<HostDirectory>;
  addHost(input: HostAdd): Promise<HostSummary>;
  updateHost(registrationId: string, patch: HostUpdate): Promise<HostSummary>;
  removeHost(registrationId: string): Promise<void>;
}

export interface GatewayHostInput {
  endpoint: string;
  useTls: boolean;
  password?: string;
}

export type GatewayHostResult =
  | { status: "added"; serverId: string; registrationId: string; label: string | null }
  /** The daemon can't reach it, so only this device may be able to. */
  | { status: "unreachable"; error: Error };

const POLL_MS = 250;
const TIMEOUT_MS = 20_000;

/** localhost in the form means the device that shows the page, not the daemon's machine. */
export function isOnThisDevice(endpoint: string): boolean {
  return parseHostPort(normalizeLoopbackToLocalhost(endpoint)).host.toLowerCase() === "localhost";
}

/** Registers the host with the daemon and waits until the daemon is connected to it. */
export async function addHostThroughGateway(
  gateway: HostGateway,
  input: GatewayHostInput,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<GatewayHostResult> {
  const target = { ...parseHostPort(input.endpoint), useTls: input.useTls };
  const connection = serializeConnectionUriForStorage({
    ...target,
    ...(input.password ? { password: input.password } : {}),
  });
  const known = await findRegistration(gateway, input.endpoint);
  if (known?.status === "online" && known.serverId) return added(known, known.serverId);

  const { registrationId } = known
    ? await gateway.updateHost(known.registrationId, { connection, enabled: true })
    : await gateway.addHost({ connection });
  // A registration that never connected would be retried forever, so a failed add leaves nothing behind.
  const discard = async () => {
    if (!known) await gateway.removeHost(registrationId).catch(() => undefined);
  };

  for (let waited = 0; waited < TIMEOUT_MS; waited += POLL_MS) {
    const { hosts } = await gateway.listHosts();
    const row = hosts.find((host) => host.registrationId === registrationId);
    if (!row) throw new Error("The host was removed while it was being added");
    if (row.status === "online" && row.serverId) return added(row, row.serverId);
    if (row.error?.code === "duplicate_host") {
      const owner = hosts.find((host) => host !== row && host.serverId === row.serverId);
      await discard();
      if (owner?.serverId) return added(owner, owner.serverId);
    }
    if (row.error) {
      await discard();
      return failure(row.error, Boolean(input.password));
    }
    await wait(POLL_MS);
  }
  await discard();
  return { status: "unreachable", error: connectionError("Connection timed out") };
}

/** Removes the daemon's registration, or else the daemon lists the host again on the next load. */
export async function removeHostFromGateway(gateway: HostGateway, serverId: string): Promise<void> {
  const { hosts } = await gateway.listHosts();
  for (const host of hosts) {
    if (host.serverId === serverId) await gateway.removeHost(host.registrationId);
  }
}

function added(host: HostSummary, serverId: string): GatewayHostResult {
  return { status: "added", serverId, registrationId: host.registrationId, label: host.label };
}

async function findRegistration(
  gateway: HostGateway,
  endpoint: string,
): Promise<HostSummary | undefined> {
  const { host, port } = parseHostPort(endpoint);
  const { hosts } = await gateway.listHosts();
  return hosts.find((entry) => {
    try {
      const url = new URL(entry.targetDescription);
      const name = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
      return url.protocol === "tcp:" && name === host.toLowerCase() && url.port === String(port);
    } catch {
      return false;
    }
  });
}

function failure(
  error: { code: string; message: string },
  sentPassword: boolean,
): GatewayHostResult {
  if (error.code === "authentication_failed") {
    throw new DaemonConnectionTestError(error.message, {
      reason: error.message,
      lastError: null,
      authFailureReason: sentPassword ? "incorrect_password" : "password_required",
    });
  }
  if (error.code === "host_offline" || error.code === "self_host") {
    return { status: "unreachable", error: connectionError(error.message) };
  }
  throw connectionError(error.message);
}

function connectionError(message: string): DaemonConnectionTestError {
  return new DaemonConnectionTestError(message, { reason: message, lastError: null });
}
