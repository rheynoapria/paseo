import type { HostAdd, HostSummary, HostUpdate } from "@getpaseo/protocol/hosts";
import { describe, expect, it } from "vitest";
import { getConnectionAuthFailureReason } from "@/utils/test-daemon-connection";
import {
  addHostThroughGateway,
  isOnThisDevice,
  removeHostFromGateway,
  type HostGateway,
} from "./serving-daemon";

function row(fields: Partial<HostSummary> & { registrationId: string }): HostSummary {
  return {
    serverId: null,
    label: null,
    source: { id: "owner", key: fields.registrationId },
    metadata: {},
    enabled: true,
    status: "connecting",
    targetDescription: "tcp://win.example.com:443",
    lastOnlineAt: null,
    nextRetryAt: null,
    error: null,
    ...fields,
  };
}

/** A daemon whose new link settles after two list calls. */
function gateway(outcome: Partial<HostSummary>, saved: HostSummary[] = []) {
  const rows = new Map(saved.map((entry) => [entry.registrationId, entry]));
  const calls: string[] = [];
  let pending: { id: string; lists: number } | null = null;
  const api: HostGateway = {
    listHosts: async () => {
      if (pending && ++pending.lists === 2) {
        rows.set(pending.id, { ...rows.get(pending.id)!, ...outcome });
      }
      return { self: { serverId: "srv_home", label: "home" }, hosts: [...rows.values()] };
    },
    addHost: async (input: HostAdd) => {
      calls.push(`add ${input.connection}`);
      pending = { id: "hst_new", lists: 0 };
      const added = row({ registrationId: "hst_new" });
      rows.set(added.registrationId, added);
      return added;
    },
    updateHost: async (id: string, patch: HostUpdate) => {
      calls.push(`update ${id} ${patch.connection}`);
      pending = { id, lists: 0 };
      const next = { ...rows.get(id)!, status: "connecting" as const, error: null };
      rows.set(id, next);
      return next;
    },
    removeHost: async (id: string) => {
      calls.push(`remove ${id}`);
      rows.delete(id);
    },
  };
  return { api, calls, rows };
}

const input = { endpoint: "win.example.com:443", useTls: true, password: "p&s=1" };
const noWait = async () => undefined;

describe("addHostThroughGateway", () => {
  it("registers the host with its password and waits until it is online", async () => {
    const { api, calls } = gateway({ status: "online", serverId: "srv_win" });
    await expect(addHostThroughGateway(api, input, noWait)).resolves.toEqual({
      status: "added",
      serverId: "srv_win",
      registrationId: "hst_new",
      label: null,
    });
    expect(calls).toEqual(["add tcp://win.example.com:443?ssl=true&password=p%26s%3D1"]);
  });

  it("reuses a registration that is already online", async () => {
    const saved = row({ registrationId: "hst_1", status: "online", serverId: "srv_win" });
    const { api, calls } = gateway({}, [saved]);
    await expect(addHostThroughGateway(api, input, noWait)).resolves.toMatchObject({
      status: "added",
      registrationId: "hst_1",
    });
    expect(calls).toEqual([]);
  });

  it("replaces the credentials of a registration that is not online", async () => {
    const saved = row({
      registrationId: "hst_1",
      status: "error",
      error: { code: "authentication_failed", message: "no" },
    });
    const { api, calls } = gateway({ status: "online", serverId: "srv_win" }, [saved]);
    await expect(addHostThroughGateway(api, input, noWait)).resolves.toMatchObject({
      status: "added",
    });
    expect(calls).toEqual(["update hst_1 tcp://win.example.com:443?ssl=true&password=p%26s%3D1"]);
  });

  it.each([
    ["p", "incorrect_password"],
    [undefined, "password_required"],
  ])("asks for the password again and keeps no registration (%s)", async (password, reason) => {
    const { api, rows } = gateway({
      status: "error",
      error: { code: "authentication_failed", message: "Host rejected the credentials." },
    });
    const failure = await addHostThroughGateway(
      api,
      { endpoint: input.endpoint, useTls: true, ...(password ? { password } : {}) },
      noWait,
    ).catch((error: unknown) => error);
    expect(getConnectionAuthFailureReason(failure)).toBe(reason);
    expect(rows.size).toBe(0);
  });

  it("reports a host the daemon cannot reach and keeps no registration", async () => {
    const { api, rows } = gateway({
      status: "offline",
      error: { code: "host_offline", message: "Cannot reach host." },
    });
    await expect(addHostThroughGateway(api, input, noWait)).resolves.toMatchObject({
      status: "unreachable",
      error: { message: "Cannot reach host." },
    });
    expect(rows.size).toBe(0);
  });

  it("uses the existing registration when the address leads to a known daemon", async () => {
    const saved = row({
      registrationId: "hst_1",
      status: "online",
      serverId: "srv_win",
      label: "windows",
      targetDescription: "tcp://other.example.com:443",
    });
    const { api, rows } = gateway(
      {
        status: "error",
        serverId: "srv_win",
        error: { code: "duplicate_host", message: "Another registration" },
      },
      [saved],
    );
    await expect(addHostThroughGateway(api, input, noWait)).resolves.toEqual({
      status: "added",
      serverId: "srv_win",
      registrationId: "hst_1",
      label: "windows",
    });
    expect([...rows.keys()]).toEqual(["hst_1"]);
  });
});

describe("removeHostFromGateway", () => {
  it("removes only the registrations of that daemon", async () => {
    const { api, rows } = gateway({}, [
      row({ registrationId: "hst_1", serverId: "srv_win" }),
      row({ registrationId: "hst_2", serverId: "srv_mac" }),
    ]);
    await removeHostFromGateway(api, "srv_win");
    expect([...rows.keys()]).toEqual(["hst_2"]);
  });
});

describe("isOnThisDevice", () => {
  it("is true only for loopback addresses", () => {
    expect(isOnThisDevice("localhost:6767")).toBe(true);
    expect(isOnThisDevice("127.0.0.1:6767")).toBe(true);
    expect(isOnThisDevice("win.example.com:443")).toBe(false);
  });
});
