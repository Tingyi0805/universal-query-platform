# SQL Server 正式建庫驗證與帳號移轉契約（2026-12-08）

## 實際驗證結果
- 已驗收應用來源 1f05dd1a8774022f7142037dbdbd81b27c826a07。
- Windows 候選包 47959392551 SUCCESS，13,979 檔 SHA256，925 runtime catalog reference PASS。
- SQL2019 fresh-schema witness 47959618342 / job 147118288129 SUCCESS，57 ledger witnesses，無舊業務資料。
- SQL2022 job 147118288538 失敗於 923 首次 NOT_INSTALLED 檢查。renderExactSidecarCatalogSql Visibility 明確要求 ProductMajorVersion='15'，因此 16 被拒絕為 REJECTED_UNKNOWN，尚無實際 DDL 差異證據。
- 保留已驗收 Runtime 與舊 CLI 所有 engine guard。只在固定 loopback、容器、全新 DB、CI 密碼及已驗證 major=16 的診斷中，以 16 取代精確的 15 predicate，保持其餘 catalog 比對不變；先確認原始 gate 拒絕，再檢查完整 Missing/Unexpected。診斷 PASS 不等於 SQL2022 正式安裝授權。
- 本次正式初始化器以已通過 SQL2019 / compat 150 為首選基準；實際正式 SQL Server 版本仍需核對。未對 SQL2022 宣告正式相容。

## 帳號移轉契約（待實作及驗證）
已核對 001_platform_identity、019_user_token_version、auth.repository、auth.service：
- AppUser 基本欄位為 Id, Username, DisplayName, PasswordHash, AuthProvider, IsActive, CreatedAtUtc, UpdatedAtUtc；019 新增 TokenVersion，登入以 bcryptjs.compare 驗證 LOCAL hash，授權由 UserRole 等新資料決定。
- 移轉保留必要身分、原 bcrypt 密碼雜湊及停用狀態；不取得明文密碼、不重新雜湊。不擅自將 AD/ORACLE 轉為 LOCAL；來源非 LOCAL 或無法使用的 hash 必須列入人工處理。不得將 hash、帳號資料或正式連線設定輸出到 CI 或 GitHub。
- 新資料庫由獨立安裝器初始化完成，舊資料庫保持完整備份且只讀來源。預設不匯入舊 UserRole / RolePermission / Query ACL / Dataset / Dashboard / PIN / Device / Session / Audit 或舊敏感欄位資料。角色與權限使用新 schema seed；至少一個有效 LOCAL 管理者必須由操作者明確指定，不自動將所有帳號升權。初始 SYSTEM_ADMIN 指派須確認後執行。
- 正式切換前必須撤銷舊登入憑證：保留帳號 ID 時需新 TokenVersion 並安全輪換 JWT_SECRET；即使重新分配 ID 也必須輪換 JWT_SECRET，避免舊 token 與新 ID 碰撞。不得複製舊 PIN/device/session tokens。金鑰及 .env 的受控更新留在本機，不能進入發行 ZIP。
- 初次建庫、帳號移轉、正式切換必須是獨立操作；明確核對來源/目標 SQL Server、DB、login、備份及目標無業務資料，禁止向舊資料庫寫入。移轉需交易、重複 username 檢查及移轉前後逐欄比對；失敗回滾，僅輸出統計與狀態。
- 實際初始化程式及帳號移轉工具尚未建置完畢；不得把 CI witness 或測試 SQL 當作正式工具，也不需要重複使用者 43 項驗收。
