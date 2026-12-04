# Baton บน Windows

เป้าหมาย: เพื่อนในทีมที่ใช้ Windows 10/11 กับ Chrome และ Claude Code หรือ Codex ใช้ baton ได้เหมือนบน macOS (ติดตั้ง, `baton run`, start/stop/status, doctor, setup, import, overlay, MCP) และทุก push รันเทสต์บน `macos-latest` และ `windows-latest` ใน GitHub Actions แบบ orbit

ต้นแบบ: orbit branch `windows-support` (`server/src/platform/` และ `.github/workflows/ci.yml`), `install.sh` ของ baton

## Phases

1. CI matrix + ชั้น platform + spike เรื่อง cookie บน Windows — สถานะ: ✓ (CI เขียวทั้ง macos-latest และ windows-latest)
2. คำสั่งที่เหลือบน Windows + `install.ps1` + e2e ใน CI ที่ติดตั้งจาก tarball ของ commit นั้น — สถานะ: ✓ (e2e 13 ข้อผ่านบน windows-latest, รีวิว 3 รอบ)
3. แจก build Windows ใน release (`publish/`, `latest.json`, README) — สถานะ: ✓ (0.4.0, CI ติดตั้งเวอร์ชันเก่าแล้ว `baton update` เป็นเวอร์ชันใหม่บน windows-latest)

## Phase 1

- `.github/workflows/ci.yml`: matrix `macos-latest` + `windows-latest`, `npm ci`, `npm test`, ตรวจว่า `install.ps1` parse ได้, เก็บ `evidence/` เป็น artifact ของ run
- `src/platform/`: `contract.js` บอกว่า baton ต้องการอะไรจากระบบ, `darwin.js` เก็บทุกอย่างที่เป็น macOS (path, `ps`, `lsof`, `osascript`/JXA, `sqlite3`, `~/.zprofile`, Keychain, `plutil`, `log`), `win32.js` เก็บของ Windows (PowerShell CIM, `taskkill`, toast, `node:sqlite`, user PATH, junction, Node.js zip), `index.js` เลือกตาม `process.platform` โค้ดส่วนอื่นใน `src/` ไม่มี `process.platform` เลย
- `package.json` `"os"` รับ `win32` แล้ว และ `nodeRuntime.windowsSha256` pin hash ของ `node-v22.23.2-win-x64.zip`
- เทสต์รันบน Windows ได้: path จาก `fileURLToPath`, checkout เป็น LF, ตรวจ mode เฉพาะระบบที่มี POSIX mode, ข้ามเทสต์ zsh / publish / Desktop extension บน Windows

### ผล spike: import sign-in บน Windows

`scripts/windows-cookie-spike.js` รันทุก push บน `windows-latest` เก็บผลใน artifact `evidence-windows-latest/cookie-spike.json`

วัดบน Chrome 158.0.8127.89, Windows 10.0.26100:

| ข้อ | ผล |
|---|---|
| Chrome ปกติเขียน cookie ของ example.test เป็น | `v20` (App-Bound Encryption) 1 แถว |
| profile อื่นที่คัด Cookies ไป ไม่คัด key | อ่านได้ 0 จาก 1, Chrome ลบทิ้งตอนเปิด |
| คัด `os_crypt.encrypted_key` (v10) ไปด้วย | อ่านได้ 0 จาก 1 |
| คัดทั้ง `encrypted_key` และ `app_bound_encrypted_key` | อ่านได้ 0 จาก 1 |
| cookie ที่ agent Chrome ตั้งเอง | เขียนเป็น `v10` และอยู่ต่อ |
| copy `Cookies` ตอน Chrome ปกติเปิดอยู่ | `EBUSY` |

สรุป: import sign-in บน Windows ใช้ไม่ได้ เพราะ Chrome 127+ ผูก cookie ไว้กับ Chrome ตัวเองของผู้ใช้ ทางที่ใช้แทนคือ login เองในหน้าต่าง agent ครั้งเดียว (agent ขอผ่าน `requestHelp`) แล้ว agent Chrome เก็บ sign-in นั้นไว้เอง

สิ่งที่ baton ทำตามผลนี้:
- `baton import` บน Windows ไม่แตะ Cookies ของ agent (ไม่ลบ sign-in ที่ผู้ใช้ทำไว้ในหน้าต่าง agent) แถว cookies ขึ้น "not copied, left unchanged" พร้อมเหตุผลและวิธีแทน, `--json` ให้ `items.cookies: null` และ `unavailable.cookies` เป็นข้อความเหตุผล ส่วน history, bookmarks, icons, IndexedDB ยังคัดได้
- Chrome ที่เปิดอยู่ถือ `Network\Cookies` ไว้ไม่ให้ใครอ่าน (`EBUSY`) แต่ History อ่านได้ตอน Chrome เปิดอยู่ (วัดใน e2e) ไฟล์ไหนถูกถือ import บอก "quit Google Chrome, then import again" แทน `EBUSY`
- `baton doctor` แถว Sign-ins บน Windows บอกเหตุผลเดียวกันและให้ login ในหน้าต่าง agent
- `baton help import` บน Windows บอกว่า sign-in ไม่ถูกคัดและเพราะอะไร

## Phase 2

- `install.ps1`: ตามขั้นของ `install.sh` (ตรวจเครื่อง, โหลด `baton-cli.tar.gz` + `.sig`, แตก, โหลด Node.js zip และตรวจ SHA-256 กับค่าที่ pin และที่ nodejs.org ประกาศ, ตรวจลายเซ็น minisign, ติดตั้งผ่าน `install-archive.js`, `baton doctor --fix`) ต่างจาก `install.sh` ตรงนี้:
  - ติดตั้งที่ `~\.local\share\baton` คำสั่งอยู่ที่ `~\.local\bin\baton.cmd` (PowerShell, cmd) และ `~\.local\bin\baton` แบบ sh (Git Bash ที่ Claude Code ใช้บน Windows) และ doctor --fix เพิ่ม `~\.local\bin` ใน user PATH (แทน `~/.zprofile`) โดยเก็บค่าเป็น REG_EXPAND_SZ เหมือนเดิม
  - `baton.cmd` ชี้ node และ baton.js แบบ relative กับ `%~dp0` เพราะ cmd อ่านไฟล์ .cmd ด้วย code page ของ console ชื่อผู้ใช้ภาษาไทยใน path จะเพี้ยน
  - ข้อมูลของ baton อยู่ที่ `%LOCALAPPDATA%\Baton` (แทน `~/Library/Application Support/Baton`)
  - `current` และ `node` ของแต่ละเวอร์ชันเป็น junction เพราะ symlink ต้องเปิด Developer Mode
  - ไม่มีขั้นเรื่อง Baton.app และไม่รับ `--cli` (ใช้ผ่าน `irm ... | iex` ส่ง argument ไม่ได้)
  - ใช้ `throw` แทน `exit` เพราะ `exit` ใน `iex` ปิดหน้าต่าง PowerShell ของผู้ใช้
- `test/e2e/install-windows.js` รันใน CI บน `windows-latest`: pack commit นั้นเป็น tarball, เซ็นด้วย key ที่สร้างในงาน, ติดตั้งด้วย `install.ps1`, แล้ว `baton --version` จาก PowerShell ใหม่ (พิสูจน์ PATH), `doctor`, help/doctor ไม่มีคำของ Mac, `start`, `run` เปิด example.com + snapshot + ภาพหน้าจอพร้อม overlay, `status` ที่ port 9333, `stop`, `import`, `sites` ตอน Chrome ปกติเปิดอยู่
- process ที่ baton ปล่อยให้รันต่อ (agent Chrome, overlay listener, update check) เริ่มผ่าน `Start-Process` เพราะ child ที่ Node spawn บน Windows รับ handle ทุกตัวที่ inherit ได้ รวมถึง stdout pipe ของคนเรียก: วัดใน CI ว่า `baton start` exit 0 แล้วแต่ pipe ค้างจน timeout 300 s ซึ่ง agent ที่เรียกผ่าน pipe (Claude Code) จะค้างตาม
- ไม่มีบน Windows โดยตั้งใจ: `redirect-opens.jxa` (Windows เปิด Chrome จาก taskbar ด้วย profile ปกติ ไม่มาถึง agent Chrome), บันทึก log ของระบบใน render-hang (Windows ไม่มี log ต่อ process ให้อ่าน)

## Phase 3

- release เดียวใช้ได้ทั้งสองระบบ: `baton-cli.tar.gz` ไม่มี Node.js อยู่ข้างใน มีแค่ JS ของ baton กับ `playwright-core` และ `ws` ส่วน Node.js แต่ละระบบโหลดเองตาม `nodeRuntime` ใน `package.json` (`sha256` ของ macOS, `windowsSha256` ของ Windows) จึงไม่มีไฟล์ release ใหม่ และ `latest.json` ยังเป็นรูปเดิม baton 0.3.2 บน macOS อ่านได้เหมือนเดิม
- `publish-public.js`: `.gitattributes` export-ignore `.github/` และ dry run พิมพ์ "publish/ and .github/ stay out of the public tree." (หยุดถ้ามี), หยุดก่อน push ถ้า tree ไม่มี `install.sh` หรือ `install.ps1`, หลัง publish เช็คว่า `raw.githubusercontent.com/GA-MO/baton/main/install.ps1` ตอบ 200 เหมือน `install.sh`, release notes บอกทั้งสองระบบและข้อจำกัด sign-in บน Windows
- CI: job `release` บน macos-latest รัน `test/e2e/release-dry-run.js` ซึ่งเรียก `publish()` แบบ dry run สองครั้ง (0.3.2 และเวอร์ชันใน `package.json`) ด้วย key ที่สร้างในงาน แล้วส่งไฟล์ให้ job `windows-install` บน windows-latest ซึ่ง serve ไฟล์ที่ 127.0.0.1:8765 ติดตั้ง 0.3.2 ด้วย `irm .../install.ps1 | iex` ตามที่ README เขียน, รันเช็คของ phase 2 ทั้งหมด, แล้วเช็ค update-check รายวันเจอเวอร์ชันใหม่และคำสั่งถัดไปแจ้งบน stderr, `baton update` ปฏิเสธ `latest.json` ที่ลายเซ็นเป็นของอีกเวอร์ชัน, `baton update` เป็นเวอร์ชันใหม่ แล้ว `baton --version` จาก PowerShell และ Git Bash บอกเวอร์ชันใหม่ และ doctor ผ่าน
- บั๊กที่ CI เจอ: Chrome profile ใหม่ถือ History ด้วย exclusive lock และ `backup()` ของ node:sqlite รายงาน lock นั้นเป็น "not an error" (วัดในเครื่อง: ตัวถือ `BEGIN EXCLUSIVE` ทำให้ `backup()` โยน "not an error" errcode 0 ส่วน `SELECT` โยน "database is locked" errcode 5) import จึงไม่เข้าทางคัดไฟล์ `win32.backupDatabase` อ่าน `sqlite_master` ก่อน backup ให้ lock ขึ้นเป็น "database is locked"

## ค้าง

- ยังไม่ได้ลองบนเครื่อง Windows จริงของทีม (CI เป็น Windows Server) โดยเฉพาะ toast แจ้งเตือน, `raise` (AppActivate) และ Claude Desktop บน Windows ที่ติดตั้งแบบ MSIX
- บน Windows ทุกการหา process ของ Chrome เรียก PowerShell หนึ่งครั้ง (`baton start` ราว 3.5 s ใน CI) และหลักฐาน render-hang บน Windows ส่วนใหญ่จะเกินงบ 1.8 s
- `baton.cmd` ที่ถูกเรียกเป็น `"baton"` (มี quote ไม่มี folder) จาก cmd หา `%~dp0` ผิด (บั๊กเก่าของ cmd) PowerShell, Git Bash และ agent ไม่เรียกแบบนั้น
- คำอธิบาย repo บน GitHub (GA-MO/baton) ตั้งจากหน้า repo ไม่ได้มาจาก publish-public.js ถ้ายังบอกแค่ macOS เจ้าของแก้เองที่ Settings ของ repo
