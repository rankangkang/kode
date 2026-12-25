import * as Context from "effect/Context";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import { AuthClientMetadata } from "@t3tools/contracts/auth";

import { type AuthPairingLinkRepositoryError, PersistenceSqlError } from "./Errors.ts";

export const AuthConnectDeviceRecord = Schema.Struct({
  proofKeyThumbprint: Schema.String,
  subject: Schema.String,
  client: Schema.NullOr(Schema.fromJsonString(AuthClientMetadata)),
  approvedAt: Schema.DateTimeUtcFromString,
});
export type AuthConnectDeviceRecord = typeof AuthConnectDeviceRecord.Type;

const TrustInput = Schema.Struct({
  proofKeyThumbprint: Schema.String,
  subject: Schema.String,
  client: Schema.NullOr(Schema.fromJsonString(AuthClientMetadata)),
  approvedAt: Schema.DateTimeUtcFromString,
});

const TrustFromActiveConnectRequestInput = Schema.Struct({
  pairingLinkId: Schema.String,
  approvedAt: Schema.DateTimeUtcFromString,
});

const ThumbprintInput = Schema.Struct({ proofKeyThumbprint: Schema.String });
const SourceInput = Schema.Struct({
  subject: Schema.String,
  proofKeyThumbprint: Schema.optionalKey(Schema.String),
});

const RemoveAllExceptInput = Schema.Struct({
  keepProofKeyThumbprint: Schema.NullOr(Schema.String),
  keepSubject: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

/** T3 Connect device keys this environment lets in without asking. A key leaves when revoked. */
export class AuthConnectDeviceRepository extends Context.Service<
  AuthConnectDeviceRepository,
  {
    /** Adds the key, or refreshes how an already trusted key describes itself. */
    readonly trust: (
      input: typeof TrustInput.Type,
    ) => Effect.Effect<void, AuthPairingLinkRepositoryError>;
    /** Atomically trusts the device key only if its approval-waiting pairing link is still active. */
    readonly trustFromActiveConnectRequest: (
      input: typeof TrustFromActiveConnectRequestInput.Type,
    ) => Effect.Effect<boolean, AuthPairingLinkRepositoryError>;
    readonly isTrusted: (
      proofKeyThumbprint: string,
      subject: string,
    ) => Effect.Effect<boolean, AuthPairingLinkRepositoryError>;
    readonly list: () => Effect.Effect<
      ReadonlyArray<AuthConnectDeviceRecord>,
      AuthPairingLinkRepositoryError
    >;
    readonly remove: (
      proofKeyThumbprint: string,
    ) => Effect.Effect<boolean, AuthPairingLinkRepositoryError>;
    readonly removeSource: (
      input: typeof SourceInput.Type,
    ) => Effect.Effect<number, AuthPairingLinkRepositoryError>;
    readonly removeAllExcept: (
      keepProofKeyThumbprint: string | null,
      keepSubject?: string | null,
    ) => Effect.Effect<number, AuthPairingLinkRepositoryError>;
  }
>()("t3/persistence/AuthConnectDevices/AuthConnectDeviceRepository") {}

const sqlError = (operation: string) => (cause: unknown) =>
  new PersistenceSqlError({ operation, cause });

/** @public */
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const trustRow = SqlSchema.void({
    Request: TrustInput,
    execute: ({ proofKeyThumbprint, subject, client, approvedAt }) =>
      sql`
        INSERT INTO auth_connect_devices (proof_key_thumbprint, subject, client_json, approved_at)
        VALUES (${proofKeyThumbprint}, ${subject}, ${client}, ${approvedAt})
        ON CONFLICT (proof_key_thumbprint) DO UPDATE
          SET client_json = CASE WHEN subject = excluded.subject
              THEN COALESCE(excluded.client_json, auth_connect_devices.client_json)
              ELSE excluded.client_json END,
            approved_at = CASE WHEN subject = excluded.subject
              THEN auth_connect_devices.approved_at ELSE excluded.approved_at END,
            subject = excluded.subject
      `,
  });

  const trustFromActiveConnectRequestRows = SqlSchema.findAll({
    Request: TrustFromActiveConnectRequestInput,
    Result: Schema.Struct({ proofKeyThumbprint: Schema.String }),
    execute: ({ pairingLinkId, approvedAt }) =>
      sql`
        INSERT INTO auth_connect_devices (proof_key_thumbprint, client_json, approved_at, subject)
        SELECT proof_key_thumbprint, requested_client_json, ${approvedAt}, subject
        FROM auth_pairing_links
        WHERE id = ${pairingLinkId}
          AND requires_connect_approval = 1
          AND proof_key_thumbprint IS NOT NULL
          AND revoked_at IS NULL
          AND consumed_at IS NULL
          AND expires_at > ${approvedAt}
        ON CONFLICT (proof_key_thumbprint) DO UPDATE
          SET client_json = CASE WHEN subject = excluded.subject
              THEN COALESCE(excluded.client_json, auth_connect_devices.client_json)
              ELSE excluded.client_json END,
            approved_at = CASE WHEN subject = excluded.subject
              THEN auth_connect_devices.approved_at ELSE excluded.approved_at END,
            subject = excluded.subject
        RETURNING proof_key_thumbprint AS "proofKeyThumbprint"
      `,
  });

  const isTrustedRow = SqlSchema.findAll({
    Request: SourceInput,
    Result: Schema.Struct({ proofKeyThumbprint: Schema.String }),
    execute: ({ proofKeyThumbprint, subject }) =>
      sql`
        SELECT proof_key_thumbprint AS "proofKeyThumbprint"
        FROM auth_connect_devices
        WHERE proof_key_thumbprint = ${proofKeyThumbprint ?? null} AND subject = ${subject}
      `,
  });

  const listRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: AuthConnectDeviceRecord,
    execute: () =>
      sql`
        SELECT
          proof_key_thumbprint AS "proofKeyThumbprint",
          subject,
          client_json AS "client",
          approved_at AS "approvedAt"
        FROM auth_connect_devices
        ORDER BY approved_at DESC, proof_key_thumbprint
      `,
  });

  const removeRows = SqlSchema.findAll({
    Request: ThumbprintInput,
    Result: Schema.Struct({ proofKeyThumbprint: Schema.String }),
    execute: ({ proofKeyThumbprint }) =>
      sql`
        DELETE FROM auth_connect_devices
        WHERE proof_key_thumbprint = ${proofKeyThumbprint}
        RETURNING proof_key_thumbprint AS "proofKeyThumbprint"
      `,
  });

  const removeSourceRows = SqlSchema.findAll({
    Request: SourceInput,
    Result: Schema.Struct({ proofKeyThumbprint: Schema.String }),
    execute: ({ subject, proofKeyThumbprint }) =>
      sql`
        DELETE FROM auth_connect_devices
        WHERE subject = ${subject}
          AND (${proofKeyThumbprint ?? null} IS NULL OR proof_key_thumbprint = ${proofKeyThumbprint ?? null})
        RETURNING proof_key_thumbprint AS "proofKeyThumbprint"
      `,
  });

  const removeAllExceptRows = SqlSchema.findAll({
    Request: RemoveAllExceptInput,
    Result: Schema.Struct({ proofKeyThumbprint: Schema.String }),
    execute: ({ keepProofKeyThumbprint, keepSubject }) =>
      sql`
        DELETE FROM auth_connect_devices
        WHERE ${keepProofKeyThumbprint} IS NULL
          OR proof_key_thumbprint IS NOT ${keepProofKeyThumbprint}
          OR (${keepSubject ?? null} IS NOT NULL AND subject IS NOT ${keepSubject ?? null})
        RETURNING proof_key_thumbprint AS "proofKeyThumbprint"
      `,
  });

  const trust: AuthConnectDeviceRepository["Service"]["trust"] = (input) =>
    trustRow(input).pipe(Effect.mapError(sqlError("AuthConnectDeviceRepository.trust")));

  const trustFromActiveConnectRequest: AuthConnectDeviceRepository["Service"]["trustFromActiveConnectRequest"] =
    (input) =>
      trustFromActiveConnectRequestRows(input).pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(sqlError("AuthConnectDeviceRepository.trustFromActiveConnectRequest")),
      );

  const isTrusted: AuthConnectDeviceRepository["Service"]["isTrusted"] = (
    proofKeyThumbprint,
    subject,
  ) =>
    isTrustedRow({ proofKeyThumbprint, subject }).pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => rows.length > 0),
      Effect.mapError(sqlError("AuthConnectDeviceRepository.isTrusted")),
    );

  const list: AuthConnectDeviceRepository["Service"]["list"] = () =>
    listRows(undefined).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(sqlError("AuthConnectDeviceRepository.list")),
    );

  const remove: AuthConnectDeviceRepository["Service"]["remove"] = (proofKeyThumbprint) =>
    removeRows({ proofKeyThumbprint }).pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.mapError(sqlError("AuthConnectDeviceRepository.remove")),
    );

  const removeAllExcept: AuthConnectDeviceRepository["Service"]["removeAllExcept"] = (
    keepProofKeyThumbprint,
    keepSubject,
  ) =>
    removeAllExceptRows({
      keepProofKeyThumbprint,
      ...(keepSubject !== undefined ? { keepSubject } : {}),
    }).pipe(
      Effect.map((rows) => rows.length),
      Effect.mapError(sqlError("AuthConnectDeviceRepository.removeAllExcept")),
    );

  return {
    trust,
    trustFromActiveConnectRequest,
    isTrusted,
    list,
    remove,
    removeSource: (input) =>
      removeSourceRows(input).pipe(
        Effect.map((rows) => rows.length),
        Effect.mapError(sqlError("AuthConnectDeviceRepository.removeSource")),
      ),
    removeAllExcept,
  } satisfies AuthConnectDeviceRepository["Service"];
});

export const layer = Layer.effect(AuthConnectDeviceRepository, make);
