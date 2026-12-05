# Zhuo Ledger（日用帳）for Obsidian

免費、獨立的個人記帳插件。支援匯入支付寶及微信支付帳單，在入帳前檢查分類、轉帳與退款，並在 Obsidian 中查看每月報表。這是 [bz bill](https://github.com/yeshimei/bz-bill) 的獨立衍生版，使用不同的插件 ID；不會自動接管原插件的設定或帳本。

## 手動安裝（桌面版）

需要 Obsidian 1.8.7 或更新版本。此版本由 GitHub 發布，並未上架 Obsidian 社群插件目錄。

1. 到 [Releases](https://github.com/yuyumagic424/zhuo-ledger/releases/latest) 下載 `zhuo-ledger-1.0.2.zip`，不必下載「Source code」。
2. 解壓後，把整個 `ob-personal-finance` 資料夾放入目標筆記庫的 `.obsidian/plugins/`。請勿覆蓋原版 bz bill。
3. 重新開啟 Obsidian，到「設定 → 第三方插件」，啟用 **Zhuo Ledger**。建議先用測試筆記庫，確認流程後再匯入正式帳單。

## 這版能做什麼

- 匯入支付寶 CSV、微信支付 XLSX。一般微信轉帳先列待核對，由你決定記入或略過。
- 以實際付款、退款日期分開記帳。跨月退款可比對既有支出；找不到唯一原付款時留待核對。
- 支援同筆消費的商品明細和不同分類；商品金額不會重複計入總支出。
- 購物記帳以消費發生為主：可靠的訂單日期優先，只有扣款資料時先用扣款日。沒有共同單號時，先保留一筆，再補另一張並手動選擇原紀錄。核對後只更新原紀錄並保留實扣金額，不依同金額自動合併。
- 可匯出月度 Markdown 報表。目前以人民幣為主，不建議混合幣別計算。

帳單匯入可在本機進行，不必開啟 AI。使用 AI 辨識截圖時須自行設定支援圖片的服務，圖片會送至你選擇的服務；服務可能另外計費。請先確認服務的隱私與使用條款。此版本的無共同單號配對流程已用模擬資料在桌面 Obsidian 驗證；尚未用原始截圖驗證 AI 辨識準確度，也未獨立驗收手機安裝。

## 開發與授權

使用 Node.js 24：`npm ci`、`npm run verify`、`npm run build`。建置產物為 `main.js`、`manifest.json`、`styles.css`。

免費提供。原始專案 [bz bill](https://github.com/yeshimei/bz-bill) 由 yeshimei 開發；保留原作者版權聲明與 [MIT 授權](LICENSE)。本插件不代表原作者或 Obsidian 官方。
