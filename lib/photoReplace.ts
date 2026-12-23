/**
 * 後台「更換投稿照片」的核心邏輯（不直接碰資料庫／Drive，依賴都由呼叫端注入，方便測試）。
 *
 * 核心原則：只更換照片本身。更新時資料庫只會寫入 previewUrl（以及用 Drive 時的 driveFileId），
 * 絕不寫入 createdAt、status、reviewedAt、reviewerId、title、caption、category 等其他欄位——
 * 所以照片牆排序（依 createdAt）、前台顯示的發布時間、審核狀態、留言全部維持原樣。
 */

export const MAX_REPLACE_BYTES = 4 * 1024 * 1024; // Vercel 單次請求本文上限約 4.5MB，留一點餘裕

export type ImageKind = "jpeg" | "png" | "webp";

/** 以檔案內容（魔術位元組）判斷真正的圖片格式，不信任瀏覽器回報的 MIME。 */
export function sniffImageType(buf: Buffer): ImageKind | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) return "png";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  return null;
}

const MIME: Record<ImageKind, string> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const EXT: Record<ImageKind, string> = { jpeg: "jpg", png: "png", webp: "webp" };

export type ReplaceCode =
  | "NO_FILE"
  | "TOO_LARGE"
  | "INVALID_IMAGE"
  | "NOT_FOUND"
  | "DRIVE_REQUIRED"
  | "SAVE_FAILED";

export class PhotoReplaceError extends Error {
  constructor(public code: ReplaceCode, message: string, public status: number) {
    super(message);
    this.name = "PhotoReplaceError";
  }
}

export type SubmissionPhotoFields = {
  id: string;
  status: string;
  previewUrl: string | null;
  driveFileId: string | null;
};

/** 實際寫入資料庫的欄位——刻意只有這兩個，測試會檢查。 */
export type PhotoUpdateData = { previewUrl: string; driveFileId?: string };

export type ReplaceDeps = {
  driveOn: boolean;
  uploadToDrive: (p: { buffer: Buffer; filename: string; mimeType: string }) => Promise<{ fileId: string; viewUrl: string }>;
  saveLocal: (buffer: Buffer, kind: ImageKind) => Promise<string>;
  update: (id: string, data: PhotoUpdateData) => Promise<unknown>;
  now?: () => number;
};

/** 這筆投稿的照片是否放在 Google Drive（已通過並上傳過的）。 */
export function isDriveBacked(s: Pick<SubmissionPhotoFields, "driveFileId" | "previewUrl">): boolean {
  return !!s.driveFileId || /^https:\/\/drive\.google\.com\//.test(s.previewUrl || "");
}

export async function replaceSubmissionPhoto(
  submission: SubmissionPhotoFields,
  buffer: Buffer,
  deps: ReplaceDeps
): Promise<{ previewUrl: string; driveFileId: string | null; storage: "drive" | "local" }> {
  if (!buffer || buffer.length === 0) throw new PhotoReplaceError("NO_FILE", "請先選擇要更換的照片。", 400);
  if (buffer.length > MAX_REPLACE_BYTES) {
    throw new PhotoReplaceError("TOO_LARGE", "照片太大，請壓縮到 4MB 以下再上傳。", 413);
  }
  const kind = sniffImageType(buffer);
  if (!kind) throw new PhotoReplaceError("INVALID_IMAGE", "圖片格式不支援，請上傳 JPG、PNG 或 WebP 格式的圖片。", 400);

  if (isDriveBacked(submission)) {
    if (!deps.driveOn) {
      throw new PhotoReplaceError(
        "DRIVE_REQUIRED",
        "這張照片存放在 Google Drive，但目前 Google Drive 設定未啟用，無法更換。請先確認 Google Drive 授權設定。",
        409
      );
    }
    // 先上傳新檔、成功後才改資料庫；上傳失敗（DriveError 等）直接往外拋，原本的照片完全不受影響。
    const stamp = (deps.now ?? Date.now)();
    const up = await deps.uploadToDrive({
      buffer,
      filename: `${submission.id}-r${stamp}.${EXT[kind]}`,
      mimeType: MIME[kind],
    });
    await safeUpdate(deps, submission.id, { previewUrl: up.viewUrl, driveFileId: up.fileId });
    return { previewUrl: up.viewUrl, driveFileId: up.fileId, storage: "drive" };
  }

  // 尚未上傳 Drive（待審核／已駁回，或沒啟用 Drive 時通過的）：存到網站儲存層，只換 previewUrl。
  // 之後若審核通過，既有流程會從 previewUrl 讀檔上傳 Drive。
  const url = await deps.saveLocal(buffer, kind);
  await safeUpdate(deps, submission.id, { previewUrl: url });
  return { previewUrl: url, driveFileId: submission.driveFileId, storage: "local" };
}

async function safeUpdate(deps: ReplaceDeps, id: string, data: PhotoUpdateData) {
  try {
    await deps.update(id, data);
  } catch {
    throw new PhotoReplaceError("SAVE_FAILED", "新照片已上傳，但更新投稿資料失敗，原本的照片維持不變。請稍後再試一次。", 500);
  }
}
