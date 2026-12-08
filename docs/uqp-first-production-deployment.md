# UQP 第一版正式建置手冊：全新資料庫（2026-12-08）

## 0. 正式建置決策與範圍

依最新使用者決策：全新資料庫，**不移轉任何舊資料，包括帳號、密碼、角色及權限**。本決策取代先前保留帳號的規劃。資料庫初始化工具原有 transfer 模式仍存在，但本案完全不使用，不設定 UQP_FIRST_SOURCE_DB、UQP_FIRST_ADMIN_USERNAME 或 UQP_FIRST_AUTH_ROTATION_PLANNED，不執行 transfer --confirm。原資料庫與完整備份暫留作回復用途，不是新系統資料來源；是否依資料保存規定處置舊 DB 另行核准。不得刪除外部 HIS/Oracle/SQL Server 業務資料。

- 已驗收程式 1f05dd1a8774022f7142037dbdbd81b27c826a07，43/43 人工驗收、378/378 瀏覽器、105/105 Client 單元。
- 初始化工具 244fa983e6c9561d3e8d8fb955c80bac719acf7a，SQL2019 實際初始化58筆 Migration 通過（CI 47991691708）。SQL2022 結構診斷通過，但正式安裝器仍只支援 SQL2019 / compatibility 150。
- 原正式套件 CI 47992435195 通過；本次只改操作文件，依新決策重新封裝。以新 ZIP 的 BUILD-INFO.json 與對應 CI 完整成功結果為準。
- 沿用 Windows Server、C:\UQP、Node 24.22.1 x64 (ABI137)、Port 3200、IIS 專屬 UQP site/pool、既有 HTTPS 與 ARR、Oracle 11 THICK（現有實際 Instant Client 路徑）。CHART 維持停用。
- 初始化後沒有使用者、Dataset、Query、Dashboard 或舊業務資料；系統內建 Role、Permission、必要 SystemSetting、schema/seed 為新建而非舊資料移轉。舊安全相依資料表結構保留，不等於移入舊設定。
- 本手冊適用既有 C:\UQP 程式目錄的正式覆蓋部署，資料庫則完全新建；不是從零安裝 Windows/IIS 的腳本。實際 SQL instance、DB 名稱、應用程式 SQL login、TLS、IIS 設定須由現場核對，不在此假定。

## 1. 部署前唯讀確認

在正式 SQL Server SSMS 執行：

    SELECT @@SERVERNAME AS ServerName,
           SERVERPROPERTY('ProductVersion') AS ProductVersion,
           SERVERPROPERTY('ProductMajorVersion') AS MajorVersion,
           SERVERPROPERTY('Edition') AS Edition;
    SELECT name, compatibility_level FROM sys.databases WHERE database_id > 4;

MajorVersion 必須為15。若非15則停止，不修改安裝器限制。記錄原 DB 名稱及預定新名稱；新 DB 必須符合 _Fresh_ 命名規則，例如 UniversalQueryPlatform_Fresh_20261208（僅建議名稱，非已建立）。Windows 執行 node -v 及 node -p "process.platform+':'+process.arch+':'+process.versions.modules"，預期 v24.22.1 與 win32:x64:137。

下載已完成 CI 的正式 ZIP，解壓至乾淨 C:\UQP_Update\UQP_Production（不可在 C:\UQP 內）。PowerShell：

    Set-Location C:\UQP_Update\UQP_Production
    Get-Content .\BUILD-INFO.json
    .\Update-UQP-Production.ps1 -VerifyOnly

須出現 UQP_PRODUCTION_VERIFY_ONLY_PASS，檔案數量及 commit/run 須與最新 CI 一致。不使用舊 PR99/100 測試更新器。此步不停止服務、不修改 SQL。

## 2. 備份與維護

正式部署經核准後，在維護時段停止原 UQP server 與專屬 IIS site/pool，確認 Port 3200 無 listener；不要停止其他 Node/IIS 服務，不使用 iisreset。備份舊 SQL DB 並確認可還原；備份完整 C:\UQP（含 server\.env、client\dist\web.config、原服務啟動設定）。所有備份與金鑰限制本機存取。禁止其他程序繼續寫入原 UQP DB，舊 DB 不刪除、不清空、不作為新 DB 的還原來源。確認回復點及足夠磁碟空間。

## 3. 建立新空白 SQL Server 資料庫

在確認過的 SQL instance，以 SSMS 管理者建立獨立新 DB（例名；依核准名稱置換）。不要使用舊資料庫名，不使用 RESTORE/資料複製作為初始化。

    USE master;
    IF DB_ID(N'UniversalQueryPlatform_Fresh_20261208') IS NOT NULL
        THROW 51000, 'TARGET_DATABASE_ALREADY_EXISTS', 1;
    CREATE DATABASE [UniversalQueryPlatform_Fresh_20261208];
    ALTER DATABASE [UniversalQueryPlatform_Fresh_20261208]
        SET COMPATIBILITY_LEVEL = 150;

若有錯誤停止並確認實際狀態，不重複執行 CREATE，不刪除資料庫。SQL 檔案位置、大小、成長方式、復原模式與備份策略依院內標準設定。初始化工具要求有效 dbo 身分 (USER_ID()=1)，使用獨立受控安裝登入，不用永久 runtime login。

## 4. 執行正式初始化（不移轉帳號）

設定本機 PowerShell 環境變數（例示，尖括號內容需自行填寫；不要貼出密碼）：

    $env:UQP_FIRST_CONNECT_HOST = '<SQL主機或IP>'
    $env:UQP_FIRST_CONNECT_PORT = '1433'
    $env:UQP_FIRST_EXPECTED_SERVER = '<@@SERVERNAME實際結果>'
    $env:UQP_FIRST_TARGET_DB = 'UniversalQueryPlatform_Fresh_20261208'
    $env:UQP_FIRST_INSTALL_LOGIN = '<獨立安裝SQL帳號>'
    $secure = Read-Host 'SQL安裝密碼' -AsSecureString
    $env:UQP_FIRST_INSTALL_PASSWORD = [System.Net.NetworkCredential]::new('', $secure).Password
    Remove-Variable secure
    $env:UQP_FIRST_APPROVAL = 'I_APPROVE_NEW_DATABASE_ONLY'
    $env:UQP_FIRST_BACKUP_VERIFIED = 'YES'

後兩項只在完成備份及取得核准後設定。TLS 預設 encrypt=true 且不信任未驗證憑證；應配置可信 SQL Server 憑證。若現場確認有必要使用 UQP_FIRST_TRUST_CERTIFICATE=YES，須依安全評估明確決定，不預設啟用。

    node .\payload\server\dist\scripts\firstProductionProvisioning.js preflight

確認 UQP_FIRST_EMPTY_TARGET_READY，且新 DB 名稱正確，再執行：

    node .\payload\server\dist\scripts\firstProductionProvisioning.js initialize --confirm

確認 UQP_FIRST_INITIALIZE_PASS:ledger=58。順序 001–026、900–921、923–927、929–933；不安裝928 CHART。不可自行重跑舊 SQL 或盲目重試。若出現提交狀態不明，先核對新 DB。

在 SSMS 選擇已確認的新 DB，唯讀驗證：

    SELECT DB_NAME() AS DatabaseName;
    SELECT COUNT(*) AS MigrationCount FROM uqp.SchemaMigration;
    SELECT COUNT(*) AS UserCount FROM uqp.AppUser;
    SELECT COUNT(*) AS UserRoleCount FROM uqp.UserRole;
    SELECT COUNT(*) AS DataSourceCount FROM uqp.DataSource;
    SELECT COUNT(*) AS DatasetCount FROM uqp.Dataset;
    SELECT COUNT(*) AS QueryCount FROM uqp.QueryDefinition;
    SELECT COUNT(*) AS DashboardCount FROM uqp.Dashboard;
    SELECT Code, IsActive, IsSystem FROM uqp.Role ORDER BY Code;

預期 MigrationCount=58，使用者及業務資料筆數=0，存在有效 SYSTEM_ADMIN 等新建系統角色。不要執行 transfer；也不直接 INSERT AppUser 或 PasswordHash。SQL 管理者為新 DB 設定專用應用程式登入及必要最小權限，另核對實際 runtime 操作授權；此權限需現場驗證，手冊不假定舊 SQL login 權限已相容。清除暫時安裝密碼及環境變數：

    Get-ChildItem Env:UQP_FIRST_* | ForEach-Object { Remove-Item -LiteralPath ("Env:" + $_.Name) }

## 5. 設定正式 server\.env

先備份，確認 UQP 停止。保留既有正確的主機與反向代理、Oracle 設定，不將原 .env 整份刪除或公開。以新值替換相應的唯一設定行，不能留重複設定；同時核對服務啟動環境無覆寫。下列為主要設定（例示，不是可直接覆蓋的完整 .env）：

    NODE_ENV=production
    PORT=3200
    LISTEN_HOST=127.0.0.1
    CLIENT_ORIGIN=https://<正式UQP主機名稱>
    PLATFORM_TIME_ZONE=Asia/Taipei
    PLATFORM_DB_SERVER=<實際SQL主機>
    PLATFORM_DB_PORT=1433
    PLATFORM_DB_DATABASE=UniversalQueryPlatform_Fresh_20261208
    PLATFORM_DB_USER=<應用程式SQL登入>
    PLATFORM_DB_PASSWORD=<應用程式SQL密碼>
    JWT_SECRET=<新隨機金鑰>
    JWT_EXPIRES_IN=8h
    BOOTSTRAP_ADMIN_TOKEN=<新一次性初始化權杖>
    DATASOURCE_ENCRYPTION_KEY=<新32-byte Base64金鑰>
    CHART_WRITER_DB_ENABLED=false
    ORACLE_DRIVER_MODE=THICK
    ORACLE_CLIENT_LIB_DIR=<現有Instant Client實際路徑>

JWT_SECRET、BOOTSTRAP_ADMIN_TOKEN、DATASOURCE_ENCRYPTION_KEY 分別獨立生成。可在受控本機私下以 node -e "console.log(require('crypto').randomBytes(32).toString('base64'))" 各生成一次，勿將結果寫入日誌、GitHub 或對話。不要重用舊 JWT_SECRET，以免舊 token 與新使用者 ID 相撞。新資料庫無舊 DataSource，故可使用新的資料來源加密金鑰。若日後啟用 PIN/kiosk，分別配置新的必要金鑰、pepper、憑證及相關政策。PLATFORM_DB_ENCRYPT、PLATFORM_DB_TRUST_SERVER_CERTIFICATE 依可信 TLS 現況設定；不要默認關閉加密。IIS ARR 同主機時檢查 TRUST_PROXY_ENABLED、TRUST_PROXY_ADDRESSES 與 HTTPS headers，僅信任實際代理地址。舊公開顯示、PIN 等旗標逐一核對，尚未重建授權前維持關閉；不自動開放 CHART。保護 .env 存取權。

## 6. 正式程式覆蓋

正式部署批准、確認新 DB 初始化與 JWT 金鑰輪換後，以系統管理員 PowerShell：

    .\Update-UQP-Production.ps1 -ExpectedDatabase UniversalQueryPlatform_Fresh_20261208 -IConfirmProductionDeployment -IConfirmDatabaseReadyAndJwtRotated

名稱須與 .env 一致。腳本不執行 SQL、不啟動服務，備份舊 binaries，保留當前 .env/Web.config，部署925 runtime reference 並逐檔驗證。記錄 BACKUP_PATH，確認 UQP_PRODUCTION_BINARY_UPDATE_PASS、UQP_PRODUCTION_EXISTING_ENV_PRESERVED 及 Web.config 保留結果。若出現錯誤不要啟動。

## 7. 首次管理員初始化（既有 /setup 功能）

保持維護限制，只允許授權管理者存取正式 HTTPS 站台；確認 IIS SPA rewrite 包含 /setup、/login、/workstation，/api 正確代理，Node port 不對外暴露。用原方式啟動 UQP server 與 UQP site/pool。檢查 HTTPS /api/status 回傳 ok；注意該端點只檢查設定是否存在，並不證明 SQL 實際連線成功。

瀏覽 https://<正式UQP主機名稱>/api/admin/bootstrap/status，預期 bootstrapRequired=true、bootstrapEnabled=true（此處實際查詢使用者資料表）。若非預期，先核對目標 DB 及設定，不刪帳號以繞過初始化。

瀏覽 https://<正式UQP主機名稱>/setup，畫面「初始化系統管理員」：
- Bootstrap Token：第5步新權杖。
- 管理員帳號：自行指定新帳號，3–100字元。
- 顯示名稱：1–200字元。
- 密碼：至少10字元，建議獨立強密碼，並確認密碼一致。
- 點選「建立 SYSTEM_ADMIN」。伺服器使用 bcrypt cost 12 加密雜湊，交易式建立 LOCAL 啟用帳號及 SYSTEM_ADMIN 角色，只允許資料庫使用者數=0 時建立。

建立成功後轉 /login，以新帳號登入，確認可開啟管理使用者。唯讀確認：
    SELECT COUNT(*) AS UserCount FROM uqp.AppUser;
    SELECT u.Username,u.IsActive,r.Code AS RoleCode
    FROM uqp.AppUser u JOIN uqp.UserRole ur ON ur.UserId=u.Id
    JOIN uqp.Role r ON r.Id=ur.RoleId;

預期只有1個新管理者及 SYSTEM_ADMIN 角色。立即停止 UQP server，將 .env 的 BOOTSTRAP_ADMIN_TOKEN 清空（同時清除服務環境變數中的權杖），重啟原 UQP server；確認 bootstrapRequired=false、bootstrapEnabled=false，原新帳號仍可登入，/setup 不可再建立初始帳號。勿輸出密碼雜湊。

## 8. 從零設定平台及上線確認

依序建立一般使用者及角色權限、DataSource（查詢專用最小權限）、Dataset 與管理者核准、Query Publisher、必要的多層查詢及個人/裝置預設、Dashboard、共用工作站 PIN 與裝置重新配對。沒有舊帳號、密碼、資料來源連線、SQL 定義、查詢設定、稽核紀錄或裝置憑證會自動出現。CHART 不啟用。完成新帳號登入、資料來源連線、合成查詢、一般查詢權限、HTTPS、資產版本與工作站/顯示設定之現場基本確認，使用合成資料，不以患者真實資料作初次測試。確認新 DB 定期備份、受限權限、日誌與時間同步後再開放使用。先前43項功能驗收不重新安排。

## 9. 回復與結案

失敗時先停止 UQP。更新器安裝錯誤會嘗試回復本次二進位檔；若啟動或現場驗證失敗，依 BACKUP_PATH 還原 server_dist、server_node_modules、client_dist、server_package.json、925_runtime_reference.sql（原無此檔則移除新增檔），再使用第2步受保護的 .env/Web.config 備份回復舊 DB 連線及原設定。確認原 DB 未異動後，經授權啟動原版；原帳號仍僅存在舊 DB。新 DB 暫留檢查，不自動刪除。若已寫入新正式資料，須評估一致性及回復策略，不直接切回。舊 DB 最終處置另依資料保存、稽核及備份規範核准。

本文件只是正式建置操作手冊更新，不表示已執行正式環境部署。實際 SQL Server 版本、正式 SQL 帳號、TLS/IIS 現場狀態與新管理者初始化尚待操作者確認。
