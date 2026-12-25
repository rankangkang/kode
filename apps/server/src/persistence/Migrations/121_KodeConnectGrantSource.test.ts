import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as AuthConnectDevices from "../AuthConnectDevices.ts";
import * as AuthPairingLinks from "../AuthPairingLinks.ts";
import * as AuthSessions from "../AuthSessions.ts";
import { runMigrations } from "../Migrations.ts";

it.effect("keeps pre-V1 approvals, pairing grants and sessions without inheriting V1 trust", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 120 });
    yield* sql`
      INSERT INTO auth_connect_devices (proof_key_thumbprint, client_json, approved_at)
      VALUES ('old-device', NULL, '2026-01-01T00:00:00.000Z')
    `;
    yield* sql`
      INSERT INTO auth_pairing_links (id, credential, method, scopes, subject, proof_key_thumbprint,
        requires_connect_approval, created_at, expires_at)
      VALUES
        ('official', 'official-bootstrap', 'one-time-token', '["orchestration:read"]', 'cloud-connect',
          'old-device', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T01:00:00.000Z'),
        ('direct', 'direct-bootstrap', 'one-time-token', '["orchestration:read"]', 'one-time-token',
          NULL, 0, '2026-01-01T00:00:00.000Z', '2026-01-01T01:00:00.000Z')
    `;
    yield* sql`
      INSERT INTO auth_sessions (session_id, subject, scopes, method, proof_key_thumbprint, issued_at, expires_at)
      VALUES ('direct-session', 'one-time-token', '["orchestration:read"]', 'dpop-access-token',
        'old-device', '2026-01-01T00:00:00.000Z', '2026-01-01T01:00:00.000Z')
    `;
    yield* runMigrations({ toMigrationInclusive: 121 });

    const devices = yield* AuthConnectDevices.AuthConnectDeviceRepository;
    const links = yield* AuthPairingLinks.AuthPairingLinkRepository;
    const sessions = yield* AuthSessions.AuthSessionRepository;
    assert.isTrue(yield* devices.isTrusted("old-device", "cloud-connect"));
    assert.isFalse(yield* devices.isTrusted("old-device", "kode-connect:new-binding"));
    const now = DateTime.makeUnsafe("2026-01-01T00:01:00.000Z");
    const official = yield* links.consumeAvailable({
      credential: "official-bootstrap",
      proofKeyThumbprint: "old-device",
      consumedAt: now,
      now,
    });
    assert.isTrue(Option.isSome(official));
    assert.isNull(Option.getOrThrow(official).grantNotAfter);
    const direct = yield* links.consumeAvailable({
      credential: "direct-bootstrap",
      proofKeyThumbprint: null,
      consumedAt: now,
      now,
    });
    assert.isTrue(Option.isSome(direct));
    const session = yield* sessions.getById({ sessionId: AuthSessionId.make("direct-session") });
    assert.equal(Option.getOrThrow(session).subject, "one-time-token");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(AuthConnectDevices.layer, AuthPairingLinks.layer, AuthSessions.layer).pipe(
        Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
      ),
    ),
  ),
);
