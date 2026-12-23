/** 後台更換投稿照片的回歸測試（純邏輯 + 原始碼守則，不連網、不碰資料庫）。 */
import assert from "assert";
import fs from "fs";
import path from "path";
import { MAX_REPLACE_BYTES, PhotoReplaceError, isDriveBacked, replaceSubmissionPhoto, sniffImageType, ReplaceDeps, PhotoUpdateData } from "../../lib/photoReplace";

let pass = 0, fail = 0;
async function t(name: string, fn: () => unknown | Promise<unknown>) {
  try { await fn(); pass++; console.log("  ✅ " + name); } catch (e) { fail++; console.log("  ❌ " + name + "\n     " + (e as Error).message); }
}
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), Buffer.alloc(32)]);
const sub = (o: Partial<{ id: string; status: string; previewUrl: string | null; driveFileId: string | null }> = {}) =>
  ({ id: "sub1", status: "approved", previewUrl: "https://drive.google.com/uc?id=OLDOLDOLDOLD1", driveFileId: "OLDOLDOLDOLD1", ...o });

function mk(over: Partial<ReplaceDeps> = {}) {
  const calls = { upload: [] as any[], local: [] as any[], update: [] as { id: string; data: PhotoUpdateData }[] };
  const deps: ReplaceDeps = {
    driveOn: true,
    uploadToDrive: async (p) => { calls.upload.push(p); return { fileId: "NEWNEWNEWNEW9", viewUrl: "https://drive.google.com/uc?id=NEWNEWNEWNEW9" }; },
    saveLocal: async (b, k) => { calls.local.push(k); return "/uploads/submissions/new-uuid." + (k === "jpeg" ? "jpg" : k); },
    update: async (id, data) => { calls.update.push({ id, data }); },
    now: () => 1700000000000,
    ...over,
  };
  return { deps, calls };
}
async function code(p: Promise<unknown>) {
  try { await p; } catch (e) { return e instanceof PhotoReplaceError ? e.code : "OTHER:" + (e as Error).message; }
  return "NO_ERROR";
}

(async () => {
  console.log("後台更換投稿照片測試");
  await t("依檔案內容判斷格式：JPEG／PNG／WebP 通過，偽裝成圖片的文字檔、GIF、空檔、HTML 拒絕", () => {
    assert.equal(sniffImageType(JPEG), "jpeg"); assert.equal(sniffImageType(PNG), "png"); assert.equal(sniffImageType(WEBP), "webp");
    for (const b of [Buffer.from("<html><script>alert(1)</script>"), Buffer.from("GIF89a....."), Buffer.alloc(0), Buffer.from("RIFFxxxxWAVEfmt "), Buffer.from([0xff, 0xd8])]) assert.equal(sniffImageType(b), null);
  });
  await t("Drive 照片：上傳新檔後只寫入 previewUrl + driveFileId，沒有任何其他欄位", async () => {
    const { deps, calls } = mk();
    const r = await replaceSubmissionPhoto(sub(), JPEG, deps);
    assert.equal(r.storage, "drive");
    assert.equal(calls.update.length, 1);
    assert.deepEqual(Object.keys(calls.update[0]!.data).sort(), ["driveFileId", "previewUrl"]);
    assert.equal(calls.update[0]!.data.previewUrl, "https://drive.google.com/uc?id=NEWNEWNEWNEW9");
    assert.equal(calls.update[0]!.data.driveFileId, "NEWNEWNEWNEW9");
    assert.equal(calls.local.length, 0);
  });
  await t("寫入資料不含 createdAt／status／reviewedAt／reviewerId／title／caption／category（發布時間與位置不變）", async () => {
    for (const s of [sub(), sub({ status: "pending", previewUrl: "/uploads/submissions/a.jpg", driveFileId: null }), sub({ status: "rejected", previewUrl: "/uploads/submissions/b.png", driveFileId: null })]) {
      const { deps, calls } = mk();
      await replaceSubmissionPhoto(s, PNG, deps);
      const keys = Object.keys(calls.update[0]!.data);
      for (const bad of ["createdAt", "status", "reviewedAt", "reviewerId", "title", "titleEn", "caption", "captionEn", "category", "nickname", "rejectionReason"]) assert.ok(!keys.includes(bad), bad);
    }
  });
  await t("Drive 檔名帶時間戳、MIME 依實際內容；不會覆蓋舊檔（每次都是新檔）", async () => {
    const { deps, calls } = mk();
    await replaceSubmissionPhoto(sub(), WEBP, deps);
    assert.equal(calls.upload[0].filename, "sub1-r1700000000000.webp");
    assert.equal(calls.upload[0].mimeType, "image/webp");
  });
  await t("待審核／已駁回（本機儲存）：只換 previewUrl，不碰 Drive，driveFileId 不寫入", async () => {
    const { deps, calls } = mk();
    const r = await replaceSubmissionPhoto(sub({ status: "pending", previewUrl: "/uploads/submissions/a.jpg", driveFileId: null }), JPEG, deps);
    assert.equal(r.storage, "local");
    assert.equal(calls.upload.length, 0);
    assert.deepEqual(calls.update[0]!.data, { previewUrl: "/uploads/submissions/new-uuid.jpg" });
  });
  await t("沒啟用 Drive 時通過的舊投稿（本機網址）也能換，維持本機儲存", async () => {
    const { deps, calls } = mk({ driveOn: false });
    const r = await replaceSubmissionPhoto(sub({ previewUrl: "/uploads/submissions/old.jpg", driveFileId: null }), JPEG, deps);
    assert.equal(r.storage, "local"); assert.equal(calls.update.length, 1);
  });
  await t("Drive 照片但 Drive 未啟用：拒絕（409），資料庫完全不動", async () => {
    const { deps, calls } = mk({ driveOn: false });
    assert.equal(await code(replaceSubmissionPhoto(sub(), JPEG, deps)), "DRIVE_REQUIRED");
    assert.equal(calls.update.length, 0); assert.equal(calls.upload.length, 0);
  });
  await t("Drive 上傳失敗：錯誤往外拋，資料庫不更新（舊照片維持不變）", async () => {
    const { deps, calls } = mk({ uploadToDrive: async () => { throw new Error("boom"); } });
    assert.equal(await code(replaceSubmissionPhoto(sub(), JPEG, deps)), "OTHER:boom");
    assert.equal(calls.update.length, 0);
  });
  await t("本機儲存失敗：不更新資料庫", async () => {
    const { deps, calls } = mk({ saveLocal: async () => { throw new Error("disk"); } });
    assert.equal(await code(replaceSubmissionPhoto(sub({ driveFileId: null, previewUrl: "/uploads/submissions/a.jpg" }), JPEG, deps)), "OTHER:disk");
    assert.equal(calls.update.length, 0);
  });
  await t("上傳成功但資料庫更新失敗：回報 SAVE_FAILED，且訊息說明原照片不變", async () => {
    const { deps } = mk({ update: async () => { throw new Error("db down"); } });
    try { await replaceSubmissionPhoto(sub(), JPEG, deps); assert.fail("should throw"); }
    catch (e) { assert.ok(e instanceof PhotoReplaceError); assert.equal((e as PhotoReplaceError).code, "SAVE_FAILED"); assert.match((e as Error).message, /維持不變/); }
  });
  await t("檔案驗證：空檔、超過大小、非圖片都在動用 Drive／儲存之前就被擋下", async () => {
    const { deps, calls } = mk();
    assert.equal(await code(replaceSubmissionPhoto(sub(), Buffer.alloc(0), deps)), "NO_FILE");
    assert.equal(await code(replaceSubmissionPhoto(sub(), Buffer.concat([JPEG, Buffer.alloc(MAX_REPLACE_BYTES)]), deps)), "TOO_LARGE");
    assert.equal(await code(replaceSubmissionPhoto(sub(), Buffer.from("not an image"), deps)), "INVALID_IMAGE");
    assert.equal(calls.upload.length + calls.local.length + calls.update.length, 0);
  });
  await t("isDriveBacked：有 driveFileId 或真正的 drive.google.com 網址才算；本機路徑與假網域不算", () => {
    assert.ok(isDriveBacked({ driveFileId: "x", previewUrl: null }));
    assert.ok(isDriveBacked({ driveFileId: null, previewUrl: "https://drive.google.com/uc?id=abc" }));
    assert.ok(!isDriveBacked({ driveFileId: null, previewUrl: "/uploads/submissions/a.jpg" }));
    assert.ok(!isDriveBacked({ driveFileId: null, previewUrl: "https://drive.google.com.evil.example/uc?id=a" }));
  });
  await t("API 原始碼守則：需管理員登入、只經 replaceSubmissionPhoto、update 只傳 data、不含 delete／createdAt", () => {
    const raw = fs.readFileSync(path.join(__dirname, "../../app/api/admin/uploads/[id]/image/route.ts"), "utf8");
    const src = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""); // 去掉註解再檢查程式碼本身
    assert.match(src, /requireAdmin\(\)/);
    assert.match(src, /replaceSubmissionPhoto\(/);
    assert.ok(!/createdAt|reviewedAt|status:\s*["']/.test(src), "route 不應寫入 createdAt/reviewedAt/status");
    assert.ok(!/\.delete\(|deleteLocalImage|remove\(/.test(src), "不應刪除舊檔");
    assert.match(src, /force-dynamic/);
  });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
