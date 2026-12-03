# Baton

เป้าหมาย: ให้ coding agent (Claude Code, Codex, Grok Build (formerly Cursor), Claude Desktop) ใช้ Google Chrome ตัวจริงแยกโปรไฟล์ของ agent ได้ โดยไม่แย่งโฟกัสจากผู้ใช้ ข้อมูลทั้งหมดอยู่ในเครื่อง ผู้ใช้ take over ได้ทุกเมื่อ และดูการทำงานผ่านหน้าต่างสดในแอป Baton (Tauri, Mac) การออกแบบอยู่ใน `docs/design/design.md` และ `docs/design/app-contract.md`

## Phases
1. ชุดแก้บั๊ก ✓
2. เปลี่ยนชื่อ ownb → baton ✓
3. หน้าต่างสดเต็มจอ (full-bleed live window) ✓
4. คำสั่งแบบ chrome-devtools (console, network, emulate, layout, metrics) ✓
5. delta snapshot ✓
6. ทดสอบหน้าตาแอป (กลุ่ม 12) และเทียบผล Baton กับ chrome-devtools MCP ใหม่ ✓
7. แก้จุดติดขัดของ Baton ที่เจอจากการเทียบผล แล้ววัดฝั่ง Baton ใหม่อีก 3 รอบ ✓ (วัดบน back office จำลอง)
8. รองรับ Windows (ผู้ใช้ 2 คน รอได้)

พักไว้ตามที่ผู้ใช้สั่ง: ติดตั้ง Claude Desktop / Cowork (`Baton.mcpb`, `Baton.plugin`) และกฎ allow ของ Codex

## สถานะ (updated 2026-10-17)
ทำแล้ว 2026-10-16 (ติดตั้งลง /Applications แล้ว ผู้ใช้เปิดดูเองและยืนยันว่าใช้ได้):
- Take over ได้จากปุ่มหรือ ⌘T เท่านั้น คลิกหรือพิมพ์บนหน้าสดตอน agent ทำงานจะขึ้น toast แทน — aac2a55
- phase 7 รวมเข้า main แล้ว — 8cb5614..d2d9ac2 วัดบน back office จำลองที่สร้างจาก transcript ของ Bench6 (เว็บจริง login ไม่ได้) อย่างละ 3 รอบ ถูกทุกรอบ: Baton เดิม 44.4 s, Baton ใหม่ 36.1 s (sleep 0 s, ไม่ชนเพดาน 5 s), devtools 32.1 s (devtools ได้เปรียบเพราะแท็บค้างจากรอบแรก รอบที่ไม่ได้เปรียบคือ 36.6 s) เทียบกับ 57.7 s ของเว็บจริงไม่ได้ หน้าจำลองและสคริปต์วิเคราะห์อยู่ใน scratchpad
- skill: ref เปลี่ยนเลขเมื่อแอป render ส่วนครอบใหม่ และตัวอย่างต่อ `loc=` สองตัว / `innerText` ของ tabpanel — 4aa3d76
- popup ออกแบบใหม่ (การ์ดงานที่รอผู้ใช้ด้านบน, แถวงานอื่น, Stop อยู่ในเมนู … และต้องยืนยัน, มุมมนของหน้าต่าง, สูงตามเนื้อหา)
- UI ทั้งแอปเป็นภาษาดีไซน์ของ Orbit (`~/Development/orbit`), ไอคอนแอปและไอคอนเมนูบาร์เป็นเครื่องหมายสองขีด — b3c9a33..1fec0e5
- Settings มีที่เดียวในหน้าต่างหลัก popup เหลือ Open Baton ⌘O, Settings… ⌘,, Quit ⌘Q — 3d9f3e9..0c6403f
- design system Orbit (ยังไม่ได้แชร์ให้ทีม)
ทำแล้วก่อนหน้า:
- agent Chrome แบบมีหน้าต่างอยู่หลังแอปอื่น (ผู้ใช้เลือกข้อ ข; ห้าม headless, ห้ามซ่อน) — 541a987
- ตัวคอยดู Dock/Spotlight แยก asked/open/self และไม่สั่งเปิด Chrome ซ้ำ — a813097, ติดตั้งลง /Applications แล้ว
- เทียบผลเสร็จแล้ว ตัวละ 3 รอบ ถูกทุกรอบ: Baton ค่ากลาง 57.7 s (43–78), devtools 38.0 s (33–49) ไม่มีตัวไหนแย่งโฟกัส log อยู่ที่ scratchpad `bench6/`
ค้าง:
- ผู้ใช้ยังไม่ได้ลองเอง: คลิก Chrome ใน Dock หลัง ⌘Q Chrome ของตัวเอง, คลิกหน้าต่างสดตอน agent กำลังทำงานต้องขึ้น toast ให้กด Take over และไม่หยุด agent, ⌘H บน Baton
- ในแอปจริงยังไม่ได้ดูละเอียด: เฟรมเรตของหน้าสดกับแสงอำพันที่กะพริบด้านบน, ฟอนต์ไทยที่ WKWebView เลือก, คลิกขวาที่แถวใน popup
- วัด Baton ใหม่บน back office จริงเมื่อ login ได้ (prompt เดิมของ Bench6) เพื่อเทียบกับ 57.7 s / 38.0 s
- รายการปรับปรุงระดับแอปสำหรับทีม (ไม่ได้แจกนอกทีม): แจ้งเตือนตอนงานจบหรือพัง และจับ space ที่ค้าง, `baton doctor`, ให้ `run_cli` รับเฉพาะคำสั่งที่อนุญาต, ลบไฟล์เก่าใน files/ downloads/, CI + type check
- คงไว้โดยตั้งใจ: port 9333 เปิดตายตัว เพราะ chrome-devtools-agent MCP ต่อเข้า port นี้
ค้นพบ:
- ที่ดูเหมือน "agent Chrome แย่งโฟกัส" ทั้งหมด คือผู้ใช้คลิกหน้าต่าง agent ใน Mission Control เอง (ดู `log show`: WindowManager expose mode + launchservicesd SETFRONT) ไม่มี run ไหนดึง Chrome ขึ้นมาเอง
- Baton ช้ากว่าเพราะวิธีใช้: ไม่มีคำสั่งรอหลังคลิก, `text=` ไปเจอข้อความที่ซ่อนอยู่หลัง modal และจำกัดขอบเขตไม่ได้, error ของ selector ที่ต่อกันไม่บอกว่าทำไม่ได้, delta ไม่ช่วยตอน modal → เพิ่มเป็น phase 7
- chrome-devtools MCP: `close_page` ปิดหน้าสุดท้ายไม่ได้, หลังปิดจะสลับไปเลือกแท็บของ space อื่น, `wait_for` ไปเจอข้อความในช่องที่เพิ่งพิมพ์
- ติดตั้ง Baton ทับตัวที่เปิดอยู่ ต้อง quit ก่อน ไม่อย่างนั้น `open` แค่ดึงตัวเก่าขึ้นมา
ถัดไป: เลือกจากรายการปรับปรุงระดับแอป หรือ phase 8 (Windows)
