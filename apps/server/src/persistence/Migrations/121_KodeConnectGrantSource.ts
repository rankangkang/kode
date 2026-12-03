import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE auth_pairing_links ADD COLUMN grant_not_after TEXT`;
  yield* sql`ALTER TABLE auth_connect_devices ADD COLUMN subject TEXT NOT NULL DEFAULT 'cloud-connect'`;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_auth_pairing_links_source
    ON auth_pairing_links(subject, proof_key_thumbprint)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_auth_sessions_source
    ON auth_sessions(subject, proof_key_thumbprint)
  `;
});
