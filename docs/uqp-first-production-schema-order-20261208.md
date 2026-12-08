# 首次正式資料庫初始化相依性（2026-12-08）

依據已驗收來源 1f05dd1a8774022f7142037dbdbd81b27c826a07 的實際 migration、923/924/925 catalog 及 929–933 operator SQL。
本文件與 fresh-schema workflow 僅驗證新空白資料庫，不是正式安裝授權。

- 001–026 + 900–921 共 48 個基礎 Migration。
- 923 requires 001/002/006/016/019/919/920/921; exact catalog + ledger.
- 924 安裝器 reviewed924SourceManifest 驗證基礎 48 項，inspect924 僅允許基礎、923、924 ledger；因此必須在 926/927 之前完成。
- 925 需要獨立 installer 及 tools/sqlserver-acceptance/drafts/925/925_dataset_display_policy.sql。程式 requireDisplaySchema 在執行時也讀取此路徑，候選包必須附此原始參照檔（不是自動執行 SQL）。
- 926、927 完成後，依序 929、930、931、932、933。928 不啟用，不將它放進 generic migration scanner。
- 舊 923/924/925 CLI 只接受 SQL Server 2019、compatibility 150。新隔離 CI 以 2019/2022 + compatibility 150 驗證同一 DDL 與 exact catalog，並不放寬舊 CLI 或宣稱 2022 正式 installer 已獲授權。
- 929–933 原測試 SQL 未修改；CI 僅在固定 loopback、指定容器名稱、新建 DB、隨機 CI 密碼下調整精確目標 guard。CI ledger witness 不是正式 Migration Ledger 規格；925 目前獨立 installer 不記 ledger。正式初始化器仍需依實測結果整合並核對交易、目標、權限及重跑行為。
- 確認 AppUser 只有基礎身分欄位及後續 schema extensions；移轉僅原 Username、DisplayName、PasswordHash、AuthProvider、IsActive 等必要身分，不複製舊 UserRole、Query ACL、PIN/session/device token。新管理者角色須明確設定。密碼雜湊不得輸出至 GitHub、CI 或對話。

正式候選包不直接安裝；完成 fresh-schema witness 與正式初始化器後才整理完整正式部署 ZIP。原 PR101 及現有資料庫保持不變。
