import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PeerLinkError } from "@t3tools/contracts/peerLink";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { linkBackOffer, linkBatchCandidates, linkBatchSummary, runLinkBatch } from "./linkBatch.ts";
import type { LinkableMachine } from "./linkRequest.ts";

const machine = (name: string, overrides: Partial<LinkableMachine> = {}): LinkableMachine => ({
  environmentId: EnvironmentId.make(`environment-${name}`),
  label: name,
  machine: "server",
  connected: true,
  connectOnly: false,
  linked: false,
  saved: null,
  urls: [`https://${name}.example.ts.net`, `http://100.64.0.1:3773`],
  ...overrides,
});
const id = (name: string) => EnvironmentId.make(`environment-${name}`);

describe("linkBatchCandidates", () => {
  it("offers only machines the client can mint a code on and has an address for", () => {
    const machines = [
      machine("ready"),
      machine("linked", { linked: true, connected: false }),
      machine("offline", { connected: false }),
      machine("connect", { connected: false, connectOnly: true }),
      machine("viewer"),
      machine("loopback", { urls: [] }),
      machine("desktop", { urls: [], viaReverseTunnel: true }),
      machine("kode", { urls: [], viaKodeConnect: true }),
    ];
    const writable = new Set([
      id("ready"),
      id("linked"),
      id("offline"),
      id("loopback"),
      id("desktop"),
      id("kode"),
    ]);
    expect(
      linkBatchCandidates(machines, writable, "loaded").map(({ machine, blocked }) => [
        machine.label,
        blocked,
      ]),
    ).toEqual([
      ["ready", null],
      ["linked", "linked"],
      ["offline", "not_connected"],
      ["connect", "not_connected"],
      ["viewer", "no_access"],
      ["loopback", "no_address"],
      ["desktop", null],
      ["kode", null],
    ]);
  });
});

describe("runLinkBatch", () => {
  it("links each machine with its own code, reports each failure, and retries only those", async () => {
    const machines = ["a", "b", "c", "d", "e"].map((name) => machine(name));
    const linked: Array<unknown> = [];
    const failures: Record<string, unknown> = {
      b: new PeerLinkError({
        reason: "pairing_rejected",
        message: "The peer refused the sign-in.",
      }),
      c: new PeerLinkError({ reason: "unreachable", message: "c did not answer." }),
      d: new PeerLinkError({
        reason: "unreachable",
        message: "d answered as another environment, Impostor.",
        answeredAs: "Impostor",
      }),
    };
    const seen: Array<string> = [];
    const outcomes = await runLinkBatch({
      machines,
      access: "auto",
      mint: async (environmentId) =>
        environmentId === id("e")
          ? Result.fail(new Error("no session"))
          : Result.succeed(`code-for-${environmentId}`),
      link: async (input) => {
        linked.push(input);
        const failure = failures[input.expectedLabel ?? ""];
        return failure === undefined ? Result.succeed(null) : Result.fail(failure);
      },
      refreshLinks: () => {},
      onOutcome: (environmentId) => seen.push(environmentId),
    });

    expect(linked[0]).toEqual({
      url: "https://a.example.ts.net",
      alternateUrls: ["http://100.64.0.1:3773"],
      expectedEnvironmentId: id("a"),
      expectedLabel: "a",
      pairingCode: `code-for-${id("a")}`,
      access: "auto",
    });
    // A machine with no code is never linked.
    expect(linked.length).toBe(4);
    expect(Object.fromEntries(outcomes)).toEqual({
      [id("a")]: { kind: "linked" },
      [id("b")]: {
        kind: "failed",
        failure: "code_refused",
        detail: "The peer refused the sign-in.",
      },
      [id("c")]: { kind: "failed", failure: "unreachable", detail: "c did not answer." },
      [id("d")]: {
        kind: "failed",
        failure: "wrong_environment",
        detail: "d answered as another environment, Impostor.",
      },
      [id("e")]: { kind: "failed", failure: "no_code", detail: null },
    });
    expect(seen.toSorted()).toEqual(machines.map((entry) => entry.environmentId));
    expect(linkBatchSummary(outcomes)).toEqual({
      linked: 1,
      failed: [id("b"), id("c"), id("d"), id("e")],
    });
  });

  it("never shows a failure that may carry the request and its pairing code", async () => {
    const outcomes = await runLinkBatch({
      machines: [machine("a")],
      access: "auto",
      mint: async () => Result.succeed("secret-code"),
      link: async (input) => Result.fail(new Error(`request failed: ${JSON.stringify(input)}`)),
      refreshLinks: () => {},
    });
    expect(outcomes.get(id("a"))).toEqual({ kind: "failed", failure: "other", detail: null });
  });
});

describe("linkBackOffer", () => {
  const source = {
    environmentId: id("source"),
    connected: true,
    writable: true,
    urls: ["https://source.example.ts.net"],
  };
  const target = { connected: true, offersLinks: true, writable: true, links: [] };
  const offer = (overrides: {
    readonly source?: Partial<Parameters<typeof linkBackOffer>[0]["source"]>;
    readonly target?: Partial<Parameters<typeof linkBackOffer>[0]["target"]> | null;
  }) =>
    linkBackOffer({
      source: { ...source, ...overrides.source },
      target: overrides.target === null ? null : { ...target, ...overrides.target },
    });

  it("is offered only when the client can make the reverse link with no pasted code", () => {
    expect(offer({})).toEqual({ kind: "offered" });
    expect(offer({ source: { urls: [], viaReverseTunnel: true } })).toEqual({ kind: "offered" });
    expect(offer({ source: { urls: [], viaKodeConnect: true } })).toEqual({ kind: "offered" });
    // An expired reverse link no longer counts: linking back renews it.
    expect(
      offer({ target: { links: [{ environmentId: id("source"), status: "expired" }] } }),
    ).toEqual({ kind: "offered" });
    expect(
      offer({ target: { links: [{ environmentId: id("other"), status: "reachable" }] } }),
    ).toEqual({ kind: "offered" });
  });

  it("says nothing where the user would not expect it", () => {
    for (const hidden of [
      offer({ target: null }),
      offer({ target: { connected: false } }),
      offer({ source: { connected: false } }),
      // Not known yet, or already linked back: offering could replace a working token.
      offer({ target: { links: null } }),
      offer({ target: { links: [{ environmentId: id("source"), status: "reachable" }] } }),
      offer({ target: { links: [{ environmentId: id("source"), status: "unreachable" }] } }),
    ]) {
      expect(hidden).toEqual({ kind: "hidden" });
    }
  });

  it("reports no source blocker once the target is linked back", () => {
    const linkedBack = [{ environmentId: id("source"), status: "reachable" as const }];
    const expired = [{ environmentId: id("source"), status: "expired" as const }];
    expect(offer({ source: { writable: false }, target: { links: linkedBack } })).toEqual({
      kind: "hidden",
    });
    expect(offer({ source: { urls: [] }, target: { links: linkedBack } })).toEqual({
      kind: "hidden",
    });
    expect(offer({ source: { writable: false }, target: { links: expired } })).toEqual({
      kind: "blocked",
      reason: "source_no_access",
    });
    expect(offer({ source: { urls: [] }, target: { links: null } })).toEqual({
      kind: "blocked",
      reason: "source_no_address",
    });
  });
});

it("links a Kode Connect machine with no address and links back the same way", async () => {
  const forward = machine("box", {
    urls: ["http://10.0.0.2:3773"],
    viaKodeConnect: true,
  });
  const source = machine("source", { urls: [], viaKodeConnect: true });
  const forwardInputs: Array<unknown> = [];
  const backInputs: Array<unknown> = [];
  const outcomes = await runLinkBatch({
    machines: [forward],
    access: "auto",
    mint: async () => Result.succeed("code"),
    link: async (input) => {
      forwardInputs.push(input);
      return Result.succeed(null);
    },
    back: {
      source: () => source,
      targets: new Set([forward.environmentId]),
      link: async (targetId, input) => {
        backInputs.push({ targetId, input });
        return Result.succeed(null);
      },
    },
    refreshLinks: () => {},
  });
  expect(forwardInputs).toEqual([
    {
      viaKodeConnect: true,
      expectedEnvironmentId: forward.environmentId,
      expectedLabel: forward.label,
      pairingCode: "code",
      access: "auto",
    },
  ]);
  expect(backInputs).toEqual([
    {
      targetId: forward.environmentId,
      input: {
        viaKodeConnect: true,
        expectedEnvironmentId: source.environmentId,
        expectedLabel: source.label,
        pairingCode: "code",
        access: "auto",
      },
    },
  ]);
  expect(outcomes.get(forward.environmentId)).toEqual({
    kind: "linked",
    back: { kind: "linked" },
  });
});

describe("runLinkBatch link back", () => {
  it("links back from each eligible machine, and a reverse failure keeps the forward link", async () => {
    const source = machine("source");
    const reverse: Array<unknown> = [];
    const minted: Array<string> = [];
    const outcomes = await runLinkBatch({
      machines: [machine("a"), machine("b"), machine("c"), machine("d")],
      access: "full-access",
      mint: async (environmentId) => {
        minted.push(environmentId);
        return Result.succeed(`code-for-${environmentId}`);
      },
      link: async (input) =>
        input.expectedLabel === "d" ? Result.fail(new Error("refused")) : Result.succeed(null),
      back: {
        source: () => source,
        targets: new Set([id("a"), id("b"), id("d")]),
        link: async (environmentId, input) => {
          reverse.push([environmentId, input]);
          return environmentId === id("b")
            ? Result.fail(
                new PeerLinkError({ reason: "unreachable", message: "source did not answer." }),
              )
            : Result.succeed(null);
        },
      },
      refreshLinks: () => {},
    });
    expect(Object.fromEntries(outcomes)).toEqual({
      [id("a")]: { kind: "linked", back: { kind: "linked" } },
      [id("b")]: {
        kind: "linked",
        back: { kind: "failed", failure: "unreachable", detail: "source did not answer." },
      },
      // Not eligible, so not attempted.
      [id("c")]: { kind: "linked" },
      // Its own link failed, so nothing links back.
      [id("d")]: { kind: "failed", failure: "other", detail: null },
    });
    // The reverse link is made on the machine, with a code minted on the source for it.
    expect(reverse[0]).toEqual([
      id("a"),
      {
        url: "https://source.example.ts.net",
        alternateUrls: ["http://100.64.0.1:3773"],
        expectedEnvironmentId: id("source"),
        expectedLabel: "source",
        pairingCode: `code-for-${id("source")}`,
        access: "full-access",
      },
    ]);
    expect(minted.filter((environmentId) => environmentId === id("source")).length).toBe(2);
    expect(linkBatchSummary(outcomes)).toEqual({ linked: 3, failed: [id("d")] });
  });
});

it("selects the desktop channel per host and keeps direct addresses for older link-back hosts", async () => {
  const modern = machine("modern", { viaReverseTunnel: true });
  const legacy = machine("legacy");
  const source = machine("desktop", { urls: ["http://192.168.1.10:3773"] });
  const forward: Array<unknown> = [];
  const backward: Array<unknown> = [];
  const outcomes = await runLinkBatch({
    machines: [modern, legacy],
    access: "approval-required",
    mint: async () => Result.succeed("code"),
    link: async (input) => {
      forward.push(input);
      return Result.succeed(null);
    },
    back: {
      source: (targetId) => ({ ...source, viaReverseTunnel: targetId === modern.environmentId }),
      targets: new Set([modern.environmentId, legacy.environmentId]),
      link: async (targetId, input) => {
        backward.push({ targetId, ...input });
        return Result.succeed(null);
      },
    },
    refreshLinks: () => {},
  });
  expect([...outcomes.values()]).toEqual([
    { kind: "linked", back: { kind: "linked" } },
    { kind: "linked", back: { kind: "linked" } },
  ]);
  expect(forward).toContainEqual({
    viaReverseTunnel: true,
    expectedEnvironmentId: modern.environmentId,
    expectedLabel: modern.label,
    pairingCode: "code",
    access: "approval-required",
  });
  expect(backward).toContainEqual({
    targetId: modern.environmentId,
    viaReverseTunnel: true,
    expectedEnvironmentId: source.environmentId,
    expectedLabel: source.label,
    pairingCode: "code",
    access: "approval-required",
  });
  expect(backward).toContainEqual({
    targetId: legacy.environmentId,
    url: "http://192.168.1.10:3773",
    expectedEnvironmentId: source.environmentId,
    expectedLabel: source.label,
    pairingCode: "code",
    access: "approval-required",
  });
});
