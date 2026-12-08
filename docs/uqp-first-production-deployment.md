# UQP 第一版正式部署包（SQL Server 2019 / Windows x64）

應用程式：1f05dd1a8774022f7142037dbdbd81b27c826a07；初始化工具：244fa983e6c9561d3e8d8fb955c80bac719acf7a。
43/43 人工驗收、378/378 瀏覽器、105/105 Client 單元；SQL2019 58筆正式 Migration 與合成帳號移轉通過。SQL2022 只完成結構診斷，本工具仍拒絕 2022。CHART 停用。

## 正式操作前（不要直接執行測試更新器）
1. 必須先核對正式 SQL Server 版本為2019、相容性150、實際 SQL server / database / login。正式操作另須批准。新資料庫必須以 _Fresh_ 字樣命名，另行在同一 SQL instance 建立全新空白 DB。舊 DB 不改名、不刪除、不清空。
2. 在維護時段停止原 UQP 服務與專屬 IIS site/pool；禁止其他寫入舊資料庫。完整 SQL 備份並確認可還原；另將 C:\UQP、server\.env、client\dist\web.config 備份至受限存取的本機目錄。備份含金鑰，不上傳。
3. 解壓至 C:\UQP_Update\UQP_Production（不在 C:\UQP 內）。以 PowerShell 執行 .\Update-UQP-Production.ps1 -VerifyOnly，核對 SHA256SUMS.csv 及 BUILD-INFO.json。Node 24.22.1 x64 ABI137。若任何驗證失敗，停止。
4. 使用獨立且具必要 dbo 權限的安裝 SQL login（不得作為永久 runtime login）。在本機設定環境變數：
   UQP_FIRST_CONNECT_HOST、UQP_FIRST_CONNECT_PORT（預設1433）、UQP_FIRST_EXPECTED_SERVER（@@SERVERNAME）、UQP_FIRST_TARGET_DB、UQP_FIRST_INSTALL_LOGIN、UQP_FIRST_INSTALL_PASSWORD。
   SQL TLS 憑證信任預設關閉，應配置可信憑證；僅經現場評估才設定 UQP_FIRST_TRUST_CERTIFICATE=YES。
   須完成備份及取得正式核准才設定 UQP_FIRST_APPROVAL=I_APPROVE_NEW_DATABASE_ONLY、UQP_FIRST_BACKUP_VERIFIED=YES。
   從解壓目錄執行 node .\payload\server\dist\scripts\firstProductionProvisioning.js preflight
   確認 UQP_FIRST_EMPTY_TARGET_READY，再以 initialize --confirm 替代 preflight，確認 UQP_FIRST_INITIALIZE_PASS:ledger=58。
   設定 UQP_FIRST_SOURCE_DB（舊 DB）、UQP_FIRST_ADMIN_USERNAME（指定一個啟用 LOCAL 帳號）、UQP_FIRST_AUTH_ROTATION_PLANNED=YES（確認已規劃 JWT_SECRET 輪換）；使用 transfer --confirm，核對 UQP_FIRST_ACCOUNTS_PASS 統計。
   未移轉舊 UserRole、Query ACL、PIN、Session、Device、Dataset、Query、Dashboard。非 LOCAL 或不合格啟用帳號將拒絕整批，須另處理。不得輸出密碼雜湊。若工具報錯或提交狀態不確定，先核對 DB，不盲目重試。
5. SQL 管理者另以最小權限配置正式 runtime login 至新 DB；驗證連線及權限。停止 UQP 且保護設定檔備份後，將 server\.env 的 PLATFORM_DB_DATABASE 指向已核對的新 DB，必要時更新新 DB login。輪換 JWT_SECRET 為新隨機強金鑰，保留 PORT=3200、原 IIS Web.config、Oracle 設定及其他核准的設定；確認服務環境變數無舊 DB 覆寫、未授權公開功能關閉。不要把安裝 login 留在 .env。清除臨時安裝環境變數。
6. 正式部署批准後，以系統管理員 PowerShell 執行：
   .\Update-UQP-Production.ps1 -ExpectedDatabase '<已初始化的新DB>' -IConfirmProductionDeployment -IConfirmDatabaseReadyAndJwtRotated
   腳本只更換程式、備份舊 binaries、保留當前 .env/Web.config、部署925 runtime reference、核對全部安裝檔；不執行 SQL、不啟停服務。輸出 BACKUP_PATH。
7. 用原啟動方式啟動 UQP；只啟動 UQP site/pool，不執行 iisreset。驗證 HTTPS /api/status、指定管理者登入、新 DB 與版本資源、一般查詢／管理流程。舊權限需重建，PIN 裝置需重新配對。不得將真實患者資料用於初次煙霧測試。

## 回復方式
任何失敗先停止 UQP。腳本安裝錯誤會嘗試回復本次二進位檔，提交不明時需人工核對。若啟動或驗證失敗，從本次 BACKUP_PATH 還原 server_dist、server_node_modules、client_dist、server_package.json，以及 925_runtime_reference.sql（原本沒有則移除新檔）；使用第2步的受保護 .env/Web.config 備份還原舊 DB 連線、金鑰及設定，確認舊 DB 未改動，才啟動原版。新 DB 保留供檢查，不自動刪除。若已發生正式新資料寫入，需先評估資料回復策略，不可直接切回。
