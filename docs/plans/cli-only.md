# Baton เหลือแค่ CLI

เจ้าของตัดสิน 2026-12-03: เลิกทำแอป (Baton.app) เหลือ CLI ทางเดียว ยังไม่มีผู้ใช้จริงนอกจากที่ทดสอบกันเอง จึงไม่มีทาง migrate จากแอป 0.2.0 นอกจากย้าย link เดิมที่ชี้เข้าแอปมาชี้ CLI

ทำทีละ phase, commit หลังจบแต่ละ phase

## P1 CLI เป็นทางติดตั้งเดียว

- `install.sh` ติดตั้ง CLI อย่างเดียว ไม่ต้องใส่ flag (`--cli` ยังรับได้) โหลด Node.js ทางการเวอร์ชันที่ pin ใน `package.json` (`nodeRuntime`) จาก nodejs.org ตรวจ SHA-256 ทั้งกับ `SHASUMS256.txt` ของ nodejs.org และกับค่าที่ pin ไว้ในแพ็กเกจ (ตอน `baton update` แพ็กเกจนั้นผ่านการตรวจลายเซ็นก่อน; install.sh เชื่อ GitHub ผ่าน HTTPS เหมือนตัว install.sh เอง) เก็บใน `~/.local/share/baton/node/<version>` ผู้ใช้ไม่ต้องมี Node
- `~/.local/bin/baton`, skill ของ agent และ entry ของ Claude Desktop ชี้ผ่าน `~/.local/share/baton/current` (ทั้ง `current/node` และ `current/bin/baton.js`) link เดิมที่ชี้เข้า Baton.app ถูกย้ายมาชี้ CLI ไม่ลบแอปของใคร
- `baton update` อัปเดต CLI และ Node เมื่อเวอร์ชันที่ pin เปลี่ยน ตรวจลายเซ็นเหมือนเดิม
- ลบ `app/` ทั้งหมด, `baton space <id> live` (มีไว้ให้หน้าต่างแอปอย่างเดียว) และ docs ของแอป
- `Baton.mcpb` และ `Baton.plugin` เรียก server จาก CLI ที่ติดตั้งไว้ (`~/.local/share/baton/current`) แทนแอป
- release มี `baton-cli.tar.gz`, `.sig`, `latest.json`, `Baton.mcpb`, `Baton.plugin` ไม่มี DMG

## P2 helper ให้ agent ช่วยผู้ใช้

- `baton doctor [--json] [--fix]`: ตรวจ Chrome, PATH, skill link, entry ของ Claude Desktop, Node ใน install, port, สิทธิ์อ่านโปรไฟล์ Chrome แล้วแก้เองในข้อที่แก้ได้ ข้อที่แก้เองไม่ได้บอกคำสั่งที่ต้องรัน
- onboarding import sign-in ที่ agent พาผู้ใช้ทำ: `baton profiles --json` และ `baton sites --json` มีอยู่แล้ว เพิ่มขั้นใน skill ว่า agent เสนอรายการไซต์ให้ผู้ใช้เลือก แล้วให้ผู้ใช้รัน `baton import` เองใน Terminal (agent ห้ามรัน import)
- แจ้งเตือนตอน `requestHelp()` จาก CLI เอง (แอปเคยส่งผ่าน AppleScript ใต้ Script Editor)
- หาให้ได้ว่า import ต้องใช้ Full Disk Access หรือไม่ บน macOS ปัจจุบัน วัดจาก Terminal, iTerm, และ shell ของ agent แต่ละตัว

### ผล P2 (2026-12-03)

- `baton doctor [--json] [--fix]` มีแล้ว; install.sh จบด้วย `baton doctor --fix` แทน `setup` + บรรทัด PATH + `agents` + `status` กฎเลือก agent ใน `node -e` ของ install.sh ย้ายไปเป็นกฎของ doctor (skill ของ agent ที่เจอ, ย้าย entry ของ Claude Desktop ที่ baton เคยเขียน, ไม่เพิ่ม Claude Desktop เอง)
- install.sh ตรวจ `baton-cli.tar.gz.sig` ด้วย key ที่ฝังใน install.sh (`UPDATER_PUB`, test บังคับให้ตรงกับ `updater.pub`) ก่อนรันโค้ดใดจาก archive
- `requestHelp()` ส่ง notification ผ่าน `osascript display notification` (macOS ลงชื่อเป็น Script Editor) `BATON_NOTIFY=off` ปิด
- Full Disk Access: วัดบน macOS 27.0.1 ด้วย `.twin-scratch/fda/probe.sh <ไฟล์ผล> <ชื่อ>` (`head -c 16` ของไฟล์ที่ import อ่าน: `Local State`, `Default/Cookies`, `History`, `Favicons`, `Top Sites`, `Bookmarks`, `IndexedDB` และ `~/Library/Safari/Bookmarks.plist`, `~/Library/Mail` เป็นตัวเทียบว่า process มี Full Disk Access หรือไม่)
  - shell ของ Claude Code ที่ Claude Desktop เปิด: ไฟล์ของ Chrome ทุกไฟล์ `Operation not permitted`, Safari และ Mail ก็ถูกปฏิเสธ โฟลเดอร์ Chrome มี xattr `com.apple.macl` (การป้องกันข้อมูลของแอปอื่นของ macOS) `baton profiles` ได้ EPERM และ `baton sites` ได้ `authorization denied` จาก sqlite3
  - Terminal.app (เจ้าของรันเอง 2026-12-03): ทุกไฟล์ของ Chrome อ่านได้ และ Safari กับ Mail ก็อ่านได้ แปลว่า Terminal เครื่องนี้มี Full Disk Access อยู่แล้ว (TCC.db ไม่มีไฟล์ จึงไม่ใช่ข้อมูล)
  - Ghostty ที่ไม่มี Full Disk Access (เจ้าของรันเอง 2026-12-03 บน macOS 27.0.1, Safari และ Mail ก็ถูกปฏิเสธ): ไฟล์ของ Chrome ทุกไฟล์ `Operation not permitted`
  - สรุป: `baton import`, `profiles` และ `sites` ต้องใช้ Full Disk Access ของแอปที่รันอยู่ README บอกให้เปิดให้ terminal ที่ใช้ import ก่อน iTerm ไม่มีในเครื่อง จึงไม่ได้วัด
  - ดังนั้น `profiles`, `sites`, `import` และ doctor ไม่เดาจากชื่อแอป แต่ลองอ่านจริง ถ้าอ่านไม่ได้ก็บอกให้เปิด Full Disk Access ให้แอปที่รันอยู่ (ชื่อจาก `__CFBundleIdentifier`) doctor ให้แถว `chrome-profiles` เป็น `off` เฉพาะใน shell ของ Claude Desktop (ที่นั่นใช้แค่ list profiles และ sites ส่วน import ผู้ใช้รันใน Terminal เอง) ที่อื่นเป็น `fail`
- โค้ดจากยุคแอป: `status()` ปิด space ที่ไม่ใช้แล้ว เก็บไว้ (ไม่มีแอป poll แล้ว แต่ agent และผู้ใช้อ่าน `status` ถ้าไม่ปิด space ที่ผู้ใช้ปิดหน้าไปหมดจะยังขึ้นว่า waiting); `_detach` รีเซ็ต emulation เอาออก (`test/e2e/inspect.js` ผ่าน 20/20 โดยไม่มีบรรทัดนั้น: Chrome ล้าง emulation เองเมื่อ run หลุดการเชื่อมต่อ)
- `baton update` ไม่ลบเวอร์ชันที่ process ของ baton ใดยังใช้อยู่ (`running/<pid>` ใต้ `~/.local/share/baton`)

## P3 overlay ในหน้า

- เมาส์ปลอมเลื่อนไปจุดที่ agent จะคลิก และวงตอนคลิก ใน agent Chrome เอง
- แถบ "Agent driving · Take over · Stop" บนหน้า ส่งกลับมาผ่าน `Runtime.addBinding` ไปที่ไฟล์ control เดียวกับ `baton space <id> takeover|stop`
- ซ่อน overlay ตอน `screenshot()` และไม่ให้ติดใน `snapshot()`

ทำแล้ว 3 ธ.ค.: overlay อยู่ใน `src/overlay-page.js` (isolated world, shadow root แบบปิด) ตัว listener คือ `src/overlay-listener.js` เป็น process แบบ detached หนึ่งตัวต่อ agent Chrome ปุ่มจึงใช้ได้แม้ไม่มี `baton run` และ overlay กลับมาเองหลังผู้ใช้ reload ปุ่มเรียก `controlSpace()` ตัวเดียวกับ `baton space` ส่วน `baton overlay --cursor on|off` เปิดเมาส์ปลอม (ปิดเป็นค่าเริ่มต้น)

ส่วนที่ต่างจากภาพที่เจ้าของอนุมัติ:

- โหมด You're driving (l2 C): แยกเป็นแถบที่ขอบล่าง (You're driving · Return to agent · Stop) กับการ์ดขั้นถัดไปที่อยู่เหนือแถบ แทนการ์ดใบเดียวที่มีปุ่มอยู่ในการ์ด ภาษาภาพเดียวกับ l2 ที่อนุมัติ ไม่ทับเมนูของเว็บ และการ์ดหลบได้เมื่อเมาส์หรือช่องที่กำลังพิมพ์อยู่ใต้การ์ด เจ้าของยืนยันแบบนี้แล้ว 3 ธ.ค.
- กรอบและวงกลมบนแถบ (l1 C) นิ่ง ไม่หมุน เพราะวัดแล้วการเคลื่อนไหวที่วิ่งตลอดทำให้คลิกของ agent ช้าลงราว 15 ms ต่อคลิก (Playwright รอ animation frame ก่อนคลิก) motion จึงมีเฉพาะตอนเปลี่ยนสถานะ
- ป้ายบอกขั้น (เจ้าของเลือก 3 ธ.ค. จากวิดีโอเทียบ): ป้ายพร้อมกรอบเส้นประเกาะ element ที่ agent กำลังทำ บอก label ของ agent หรือ action กับชื่อ element และเลขขั้นใน timeline ตอน You're driving ป้าย When you return ชี้ element ของขั้นที่ agent หยุดไว้ ถ้าหา element ไม่เจอ (เปลี่ยนหน้าแล้ว หรือ element หายไป) ใช้การ์ดขั้นถัดไปเดิม ระหว่างที่ run ใช้หน้า ป้ายกระโดดไปที่ใหม่ก่อน action เริ่มและนิ่งตลอด action ไม่เลื่อนแบบในวิดีโอ เพราะการเคลื่อนไหวระหว่าง action ทำให้คลิกช้าลง เมื่อไม่มี run ใช้หน้า (ผู้ใช้เลื่อนหน้า หรือตอน You're driving) ป้ายเลื่อนนุ่ม ไม่มีวงหลังคลิก
- แถบหาช่องว่างที่ขอบบนเพื่อไม่ทับเมนูของเว็บ ถ้าไม่มีช่องว่างจะย่อเป็นป้ายเล็กแล้วเปิดเมื่อชี้ ปุ่มรับเฉพาะเมาส์ที่เข้ามาแบบคน คลิกของ agent จึงทะลุไปถึงหน้าเว็บโดยไม่ต้องสลับอะไรในแต่ละ action

## ของที่แอปเคยทำ และไปอยู่ที่ไหน

| แอปเคยทำ | หลังจากนี้ |
|---|---|
| ติดตั้งด้วย DMG และ install.sh, Node ในแอป | P1: install.sh ติดตั้ง CLI พร้อม Node ที่ pin |
| อัปเดตจากเมนูบาร์, ตั้งค่า "Check for updates automatically" | P1: `baton update`, `baton update --auto-check on\|off` |
| onboarding ขั้น Agents (เลือก agent แล้ว Install) | P1: install.sh รัน `baton setup --cli` ให้ agent ที่เจอ; Claude Desktop ใช้ `baton setup --agents claude-desktop` |
| onboarding ขั้น Chrome profile, Sites, Import | P2: agent พาทำผ่าน `profiles --json`, `sites --json` แล้วผู้ใช้รัน `baton import` เอง |
| คำแนะนำ Full Disk Access ในขั้น Import | P2: ต้องใช้ (วัดแล้ว) README บอกให้เปิดให้ terminal ก่อน import และ `baton doctor` บอกว่าแอปที่รันอยู่อ่านได้หรือไม่ |
| แจ้งเตือนเมื่อ agent ขอความช่วยเหลือ | P2: แจ้งเตือนจาก CLI |
| หน้าต่างรายการ space และ live view ของแต่ละหน้า | P3: overlay ในหน้าต่าง Chrome ของ agent เอง; ระหว่างนี้ `baton status`, `baton space <id> show`, `preview`, `watch` |
| Take over, Return to agent, Stop จากหน้าต่าง | ตอนนี้ `baton space <id> takeover\|release\|stop`; P3: ปุ่มบนแถบ overlay |
| timeline ของ action ใน space | ตอนนี้ `baton space <id> actions`; P3: เมาส์ปลอมและวงคลิกให้เห็นในหน้า |
| ตอบ "Leave site?" แทนผู้ใช้ตอนแสดง space | ผู้ใช้ตอบในหน้าต่าง agent Chrome เอง (ไม่ต้องย้าย) |
| จำนวน space ที่เมนูบาร์ | ไม่ย้าย: `baton status` |
| ให้ front กลับไปแอปที่ผู้ใช้อยู่เมื่อซ่อนหน้าต่าง Baton | ไม่มีหน้าต่าง Baton แล้ว; การกันไม่ให้ agent Chrome แย่ง focus อยู่ใน CLI เหมือนเดิม |
| Stop agent browser | `baton stop` |
