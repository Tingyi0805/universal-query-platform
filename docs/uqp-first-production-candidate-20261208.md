# UQP 首次正式版本整理（2026-12-08）

已驗收應用程式基準：`1f05dd1a8774022f7142037dbdbd81b27c826a07`。PR #101 人工驗收 43/43；CI 47785399689：Playwright 378/378、Client 105/105；原測試 ZIP 47785399749：13,985 檔案 SHA-256 PASS。驗收紀錄：https://github.com/Tingyi0805/universal-query-platform/pull/101#issuecomment-7477658815

## 1. 正式版本建置
本分支從已驗收 SHA 建立，獨立於 PR #101。獨立 Windows x64 workflow 固定取出該 SHA，Node 24.22.1 / ABI 137 / npm 12.2.1，建置及 native load、封裝後逐檔 SHA-256 readback。產出僅應用程式候選包，非完整正式部署包，不附測試更新器、測試目標 SQL、環境設定或密碼。完成 CI 後核對候選包版本；不重新要求人工驗收。CHART 維持停用，未宣稱已完成 CHART 四個正式 Gate。

## 2. 資料庫重建（尚未完成）
既有 database/migrations 001–026、900–921、926、927；923/924/925 為另外管理的安裝契約，須確認實際相依與順序；929–933 現為限定測試環境的 operator SQL，須整理為正式初始化契約並在全新隔離 SQL Server 2019/2022 驗證。928 CHART 不納入啟用。不得直接執行所有舊測試 SQL 或移除其目標檢查。
保留原帳號、密碼雜湊及必要身分欄位；不移轉舊業務資料、Query ACL、PIN/Session/Device 憑證或舊敏感欄位配置。必要帳號角色映射及首次管理者配置須另核對。保留舊 DB 完整備份，建立新 DB，不破壞原資料庫；目標名稱、帳號移轉範圍及新 DB 啟用須經確認。尚未連線至實際 SQL Server。

## 3. 正式部署（尚未授權）
待完整初始化及正式更新流程驗證後，才整合完整部署 ZIP。沿用 C:\UQP、Port 3200、IIS UQP site/pool、既有 .env/Web.config 及 Oracle 11 THICK/Instant Client；只有核准的資料庫切換及必要安全設定允許調整。停用 CHART；不啟動未授權的 PIN 或其他公開資料路徑。備份後由操作者明確批准正式安裝，不能以本候選包直接上線。PR #101 未合併；此分支亦不自動合併。
