/** 首頁橫幅版面守門測試（原始碼層級）：左緣對齊、IP 不疊字、Cookie 不被助理蓋住。實際像素由 Playwright 量測另行驗證。 */
import assert from "assert";
import fs from "fs";
import path from "path";
const read = (f: string) => fs.readFileSync(path.join(__dirname, "../..", f), "utf8");
let pass = 0, fail = 0;
function t(name: string, fn: () => void) { try { fn(); pass++; console.log("  ✅ " + name); } catch (e) { fail++; console.log("  ❌ " + name + "\n     " + (e as Error).message); } }
const W = "w-[92%] sm:w-[93%] lg:w-[94%]";
const hero = read("components/HeroBanner.tsx"), nav = read("components/Navbar.tsx"), home = read("components/HomeContent.tsx"), cookie = read("components/CookieConsent.tsx"), willo = read("components/ai/WilloAssistant.tsx");

t("首頁導覽列、橫幅文字、重要公告使用同一組寬度（左緣對齊）；其他頁面導覽列維持 max-w-7xl", () => {
  assert.ok(hero.includes(`mx-auto ${W}`)); assert.ok(home.includes(`mx-auto ${W}`)); assert.ok(nav.includes(`pathname === "/" ? "${W}"`));
  assert.ok(nav.includes("max-w-7xl px-4 sm:px-6 lg:px-8"));
});
t("橫幅：寬螢幕等比例增高（lg:min-h-[39.9vw]），文字區寬度有上限，避免 IP 疊在一起或壓到文字", () => {
  assert.ok(hero.includes("lg:min-h-[39.9vw]")); assert.ok(hero.includes("lg:max-w-[min(42rem,58%)]"));
});
t("IP 角色定位基準仍是整個橫幅（不改後台自訂位置的意義）", () => {
  assert.ok(hero.includes("absolute z-10 ${ipClass(id)}")); assert.ok(/left:\$\{s\.x\}%;top:\$\{s\.y\}%/.test(read("lib/home/ipLayout.ts")));
});
t("標題平衡換行，避免單字落到第二行", () => assert.ok(hero.includes('textWrap: "balance"')));
t("Cookie 提示的層級高於浮動助理，「我同意」按鈕不會被蓋住", () => {
  const z = (s: string) => Number((s.match(/z-\[(\d+)\]/) ?? [])[1]);
  assert.ok(z(cookie) > z(willo), `${z(cookie)} <= ${z(willo)}`);
});
console.log(`\n通過 ${pass}，失敗 ${fail}`); process.exit(fail ? 1 : 0);
