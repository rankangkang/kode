// oxlint-disable effecttsgo/crypto-random-uuid -- The hosted client runs in a secure browser context with Web Crypto.
import { attachmentUploadError } from "@t3tools/client-runtime/state/attachment-uploads";
import {
  createAttachmentEnvironmentAtoms,
  runAttachmentUploadCycle,
  deletePendingAttachmentUpload,
} from "@t3tools/client-runtime/state/attachments";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import {
  AuthOrchestrationOperateScope,
  sessionGrantsScope,
  type EnvironmentId,
  type ChatFileAttachment,
  type UploadChatAttachment,
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  isProviderSendTurnSupportedImageMimeType,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import { registry, runtime, session } from "./runtime";
import { m } from "./i18n/messages";
import { msg } from "gt-react";
import type { ComposerDraft } from "./drafts";

async function sendFile(url: string, file: File, mimeType: string, signal: AbortSignal) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": mimeType },
    body: file,
    signal,
    redirect: "error",
    credentials: "omit",
  });
  if (!response.ok) throw new Error(String(response.status));
}
const api = createAttachmentEnvironmentAtoms(runtime);
export async function prepareAttachments(
  environmentId: EnvironmentId,
  files: ComposerDraft["attachments"],
) {
  const attachments: Array<UploadChatAttachment | ChatFileAttachment> = [];
  const release = (attachmentId: string) =>
    deletePendingAttachmentUpload({ environmentId, registry, remove: api.remove, attachmentId });
  try {
    for (const { attachment } of files) {
      if (attachment.type === "image") {
        attachments.push(attachment);
        continue;
      }
      const { file, ...upload } = attachment;
      const result = await Effect.runPromise(
        runAttachmentUploadCycle({
          registry,
          environmentId,
          upload,
          createUploadUrl: api.createUploadUrl,
          remove: api.remove,
          resolveUploadUrl: (relative) => {
            const access = registry.get(session.sessionStateValueAtom(environmentId));
            const current = registry.get(session.preparedConnectionValueAtom(environmentId));
            return access &&
              sessionGrantsScope(access, AuthOrchestrationOperateScope) &&
              Option.isSome(current) &&
              relative.startsWith("/api/attachments/upload/")
              ? resolveAssetUrl(current.value.httpBaseUrl, relative)
              : null;
          },
          transport: (url) =>
            Effect.tryPromise({
              try: (signal) => sendFile(url, file, upload.mimeType, signal),
              catch: attachmentUploadError,
            }),
        }),
      );
      if (result.status === "failed") {
        if (result.attachmentId) release(result.attachmentId);
        throw new Error(m(msg("File upload failed. Check the connection and try again.")));
      }
      attachments.push({ ...upload, id: result.attachmentId });
    }
    return attachments;
  } catch (error) {
    for (const item of attachments) if (item.type === "file") release(item.id);
    throw error;
  }
}

async function readImage(file: File): Promise<UploadChatAttachment> {
  if (!isProviderSendTurnSupportedImageMimeType(file.type))
    throw new Error(m(msg("Choose a PNG, JPEG, WebP or GIF image.")));
  if (file.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)
    throw new Error(m(msg("Choose an image smaller than 10 MB.")));
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error(m(msg("Could not read image."))));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return { type: "image", name: file.name, mimeType: file.type, sizeBytes: file.size, dataUrl };
}

export async function readAttachments(files: File[], attachments: ComposerDraft["attachments"]) {
  const candidates = files.map((file) => ({
    type: "file" as const,
    file,
    name: file.name.slice(0, 255),
    mimeType: file.type || "application/octet-stream",
    sizeBytes: file.size,
  }));
  const limit = getProviderAttachmentLimitError([
    ...attachments.map((image) => image.attachment),
    ...candidates.map((data) => ({
      ...data,
      type: isProviderSendTurnSupportedImageMimeType(data.mimeType) ? "image" : "file",
    })),
  ]);
  if (limit) throw new Error(limit);
  return Promise.all(
    candidates.map(async (data) => {
      if (!data.sizeBytes || data.sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES)
        throw new Error(m(msg("Choose a non-empty file up to 50 MB.")));
      const attachment = isProviderSendTurnSupportedImageMimeType(data.mimeType)
        ? await readImage(data.file)
        : data;
      return { id: crypto.randomUUID(), attachment };
    }),
  );
}
