import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/requireAdmin";
import { prisma } from "@/lib/prisma";
import { isDriveConfigured, uploadBufferToDrive } from "@/lib/driveService";
import { getStorage } from "@/lib/storage";
import { DriveError, describeError } from "@/lib/googleDriveOAuth";
import { PhotoReplaceError, replaceSubmissionPhoto } from "@/lib/photoReplace";

export const dynamic = "force-dynamic";

/**
 * 後台「更換投稿照片」：只換照片本身。
 * 資料庫只會寫入 previewUrl（Drive 照片另加 driveFileId），投稿時間、狀態、標題、說明、分類、
 * 留言全部不動，所以照片牆排序與前台顯示的發布時間維持不變。舊檔不會被刪除。
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "請先登入管理後台。" }, { status: 401 });

  let file: File | null = null;
  try {
    const form = await req.formData();
    const f = form.get("file");
    if (f instanceof File) file = f;
  } catch {
    return NextResponse.json({ error: "無法讀取上傳的檔案，請重新選擇照片。", code: "NO_FILE" }, { status: 400 });
  }
  if (!file) return NextResponse.json({ error: "請先選擇要更換的照片。", code: "NO_FILE" }, { status: 400 });

  const submission = await prisma.photoSubmission.findUnique({
    where: { id: params.id },
    select: { id: true, status: true, previewUrl: true, driveFileId: true },
  });
  if (!submission) return NextResponse.json({ error: "找不到這筆投稿。", code: "NOT_FOUND" }, { status: 404 });

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    const result = await replaceSubmissionPhoto(submission, buffer, {
      driveOn: isDriveConfigured(),
      uploadToDrive: uploadBufferToDrive,
      saveLocal: (buf, kind) =>
        getStorage().put("submissions", `${crypto.randomUUID()}.${kind === "jpeg" ? "jpg" : kind}`, buf),
      // 只寫入照片欄位；刻意不碰 createdAt／status／reviewedAt 等其他欄位。
      update: (id, data) => prisma.photoSubmission.update({ where: { id }, data, select: { id: true } }),
    });
    return NextResponse.json({ ok: true, previewUrl: result.previewUrl, storage: result.storage });
  } catch (err) {
    if (err instanceof PhotoReplaceError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    console.error("[photo-replace]", describeError(err));
    if (err instanceof DriveError) {
      const status = err.code === "DRIVE_UPLOAD_FAILED" ? 502 : 409;
      return NextResponse.json({ error: err.message, code: err.code }, { status });
    }
    return NextResponse.json({ error: "更換照片失敗，原本的照片維持不變，請稍後再試一次。", code: "SAVE_FAILED" }, { status: 500 });
  }
}
