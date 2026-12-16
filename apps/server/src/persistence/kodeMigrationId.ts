// Kode shipped two insertions in the upstream history. Keep persisted IDs stable.
export function kodeMigrationId(upstreamId: number) {
  return upstreamId + Number(upstreamId >= 121) + Number(upstreamId >= 127);
}
