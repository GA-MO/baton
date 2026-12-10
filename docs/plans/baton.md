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
9. `selectOption()` เลือกค่าใน dropdown แบบ custom (Radix Select, cmdk/combobox) ได้ในคำสั่งเดียว (แผนอยู่หัวข้อ "Phase 9" ท้ายไฟล์ พร้อมสั่งทำ)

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
ถัดไป: phase 9 (custom dropdown) พร้อมสั่งทำ หรือเลือกจากรายการปรับปรุงระดับแอป

## Phase 9: selectOption บน dropdown แบบ custom

ลองจริง 2026-12-09 บน checkout 7093767 ด้วย verify skill (scratch Chrome, `BATON_PORT=$TWIN_PORT`) ไฟล์ทดลองอยู่ใน `.twin-scratch/dropdowns/` ของ worktree `gamo-plan-custom-select` (หายเมื่อปิด run ผลสำคัญยกมาไว้ข้างล่างแล้ว)

### ทำไมต้องทำ
hady เจอปัญหาเดียวกันและแก้จนวัดผลได้ (repo `~/Development/hady`, branch `origin/gamo/console-skills`):
- ก่อนแก้ ชุด full_1206 ล้มด้วย "dropdown shows no options" 5 ครั้ง ทุกครั้งเกิดหลัง model คลิกเปิด dropdown เองก่อนแล้วสั่ง select (commit ff3ede6)
- บน Radix order filter ของ demo, select ตอบว่า "selected" ทั้งที่ option ยังไม่ถูกเลือกและ list ยังเปิด (2e57418)
- หลังแก้ ชุด select_check ผ่าน 12/12 (O01 O02 O03 C02 P01 P20 เคสละ 2 รอบ, Haiku; cc923ce) และ filter สถานะต่อด้วยช่องทางลดรายการ 5,000 → 612 → 130 (8fea114)
- `docs/bench/weak-spots.md` นับ action `select` 18 ครั้ง พัง 2 (11%) ทั้งสองครั้งเป็น ant-select ที่ถูกบังด้วย `.ant-select-selection-item`

### วันนี้ Baton ทำอย่างไร พังตรงไหน
`selectOption()` (`src/runtime.js:1782`) ส่งต่อให้ `locator.selectOption()` ของ Playwright ตรงๆ จึงใช้ได้กับ `<select>` เท่านั้น หน้าทดลองมี `<select>` ธรรมดา, Radix Select 2.2.5 สองตัว (4 ค่า และ 60 ค่าที่ต้องเลื่อน) และ combobox แบบ shadcn (Popover 1.1.14 + cmdk 1.1.1) โหลดจาก esm.sh พร้อม animation ตอนเปิดแบบ shadcn ผลที่ได้:

| ลอง | ผล |
|---|---|
| `<select>` ด้วยค่า หรือ `{ label }` | ติด 183–189 ms |
| `<select>` ค่าที่ไม่มี ("Durian") | รอ 3 s แล้วตอบ effect-unknown |
| `selectOption` บนปุ่ม Radix หรือปุ่ม cmdk | พังทันที effect-unknown |
| `selectOption` บน listbox, option หรือช่องค้นหา cmdk ที่เปิดอยู่ | พังทันที effect-unknown |
| click ปุ่ม แล้ว click option (Radix, cmdk) | ติดทุกครั้ง รวม 491–496 ms มี animation |
| Radix 60 ค่า click "Country 55" | ติด แม้ snapshot เห็นแค่ 22 ค่าแรก |
| cmdk: click ปุ่ม, fill "gar", Enter | ติด |
| Radix: focus, Enter, พิมพ์ "Sh", Enter | ติด ("Shipped") |
| cmdk แบบ shadcn: click option ที่เลือกอยู่แล้ว | ค่าถูกล้างเป็นว่าง |

สรุปจุดพัง:
1. snapshot แสดง `<select>` กับปุ่มของ Radix และของ shadcn เป็น `combobox "…"` เหมือนกันทุกตัว agent จึงแยกไม่ออกและเรียก `selectOption` กับ custom dropdown ซึ่งพัง 6 จาก 6 แบบที่ลอง
2. ข้อความ error ผิด: Playwright ปฏิเสธก่อนส่ง input ("Element is not a <select> element") แต่ `#receipt` (`src/runtime.js:1227`) ห่อทุก error ของ action ที่ `effect: true` เป็น `effectUnknown()` (`src/runtime.js:2280`) agent จึงได้ยินว่า "may or may not have taken effect" ทั้งที่ไม่มีอะไรถูกส่ง และไม่ได้คำแนะนำว่าให้ click แทน ค่าที่ไม่มีใน `<select>` ก็ได้ข้อความเดียวกันหลังรอ 3 s แทนที่จะบอกรายการค่าที่มี
3. ทางที่ใช้ได้วันนี้ต้องใช้ 3 call (click, snapshot หาชื่อ option, click) และ snapshot แบบ viewport ไม่เห็น option ที่ต้องเลื่อน
4. click option ที่เลือกอยู่แล้วใน combobox แบบ shadcn คือการล้างค่า ("เลือก X" ซ้ำจึงทำลายค่าเดิม)
5. cmdk ใส่ `aria-selected=true` ให้ option ที่ highlight อยู่ (เห็น "Kitchen" เป็น true ทันทีที่เปิด) จึงใช้ `aria-selected` ตัดสินว่า "เลือกแล้ว" ใน cmdk ไม่ได้ ส่วน Radix Select ใส่ทั้ง `data-state=checked` และ `aria-selected=true` ให้ค่าที่เลือก และ snapshot แสดง `[selected]`

ที่ไม่เจอใน Baton: hady ต้อง click option ซ้ำหลัง 300 ms เพราะ Radix ไม่รับ click แรกหลังเปิด แต่ hady ยิง event สังเคราะห์ในหน้า Baton ใช้ pointer จริงของ Playwright ที่รอ element นิ่งก่อน click ผลบน Radix ที่มี animation ติดตั้งแต่ครั้งแรกทุกครั้ง จึงไม่ยกการ click ซ้ำมา ให้ตรวจว่าติดแล้วบอก agent แทน

### ยกอะไรจาก hady
ไฟล์ต้นทาง `driver/src/page/widgets.ts` (อ่านด้วย `git show origin/gamo/console-skills:driver/src/page/widgets.ts`)

ยกมา:
- `pickOption()` (บรรทัด 10): ตรงทุกตัว → ตรงแบบไม่สนตัวพิมพ์และช่องว่าง → substring ที่ตรงตัวเดียว ไม่เจอหรือกำกวมให้ throw พร้อมรายการค่า 30 ตัวแรกและ "and N more" เป็นฟังก์ชันล้วน พร้อม test ใน `widgets.test.ts`
- `chosen()` (บรรทัด 108): `data-state=checked` หรือ `aria-checked=true` หรือ `aria-selected=true` ที่ไม่ใช่ `[cmdk-item]` ผลทดลองข้อ 5 ยืนยันกฎนี้
- กฎของ `clickOption()` (บรรทัด 117) ยกเว้นการ click ซ้ำ: ถ้าเลือกอยู่แล้วไม่ต้อง click, หลัง click ต้องเห็นว่า list ปิดหรือ option ถูก mark ว่าเลือก, ถ้า list วาด option ใหม่ให้หาจากชื่อเดิม
- กฎ "เปิดอยู่แล้ว" ของ `ariaCombobox` (บรรทัด 133–159): `aria-expanded=true` หรือ list ของตัวเอง (`aria-controls`/`aria-owns`) แสดง option อยู่ ถ้าเปิดแล้วห้าม click ปุ่มซ้ำ เพราะจะปิด list (ต้นเหตุ 5 ครั้งใน full_1206)
- `openList` (บรรทัด 161): รับ selector ที่ชี้ listbox หรือ option ใน list ที่เปิดอยู่ (ผลทดลองแถว 4)
- test ของ Chrome ใน `driver/src/page/frames.test.ts` บรรทัด 270–315 เป็นต้นแบบของ fixture: dropdown ที่ model เปิดไว้แล้ว, list หลายค่าที่เลือกไว้แล้ว, list ที่ไม่เคยรับ click

ไม่ยก:
- การหา element, scroll, เช็กว่าถูกบัง, `click()`/`mouseDown()`/`setNativeValue()` สังเคราะห์ และ `settle()` ของ hady เพราะ Baton มี `_locate`, `#whenActionable` และ `#receipt` ที่รอหน้านิ่งอยู่แล้ว และใช้ pointer กับ keyboard จริงของ Playwright
- การ click ซ้ำหลัง 300 ms (เหตุผลอยู่ข้างบน)
- `nativeSelect` เพราะ Playwright ทำได้แล้ว
- `reactSelect` (บรรทัด 69) และ `moveItem` (บรรทัด 231): react-select เลือกได้ด้วย click ปุ่ม, fill, click option อยู่แล้ว ไม่มีหลักฐานว่า agent ของ Baton พังที่นี่ ถ้าจะทำเป็น phase แยกพร้อม fixture ของตัวเอง

### API ที่ agent เห็น
ขยาย `selectOption(selector, value)` เดิม ไม่เพิ่มคำสั่งใหม่ เพราะ snapshot เรียกทั้งสองแบบว่า `combobox` agent จึงเลือกคำสั่งตามชนิดไม่ได้ ถ้ามีสองคำสั่ง agent จะเลือกผิดเหมือนวันนี้

- element เป็น `<select>`: ทางเดิมของ Playwright ทุกอย่าง (ค่า, `{ label }`, `{ index }`, array, `null`) script เดิมไม่เปลี่ยน
- element เป็น `role=combobox`, `aria-haspopup=listbox|true`, `role=listbox` หรือ `role=option`: ทางใหม่ รับ string หรือ `{ label }` เท่านั้น
- ทางใหม่ได้ `{ index }`, array หรือ `null`: error ชนิด not-actionable บอกว่ารองรับแค่ชื่อ option หนึ่งค่า ไม่ส่งอะไรไปที่หน้า
- element อื่น: not-actionable ว่า "X is a button, not a dropdown: click it, then click the option" แทน effect-unknown

ลำดับของทางใหม่:
1. ถ้า list ยังไม่เปิด ให้ click ปุ่มด้วย locator ของ Playwright แล้วรอ option ที่มองเห็นใน list ของปุ่มนั้น (`aria-controls`/`aria-owns` ซึ่ง Radix ใช้ชี้ listbox และ shadcn ใช้ชี้ Popover ที่มี listbox ของ cmdk อยู่ข้างใน) ถ้าไม่มี ให้ใช้ listbox ที่มองเห็นตัวเดียวบนหน้า
2. อ่านชื่อ option ทั้งหมดใน list (รวมตัวที่ต้องเลื่อน) แล้วใช้ `pickOption()`
3. ไม่เจอ และ list มีช่องพิมพ์ (`[cmdk-input]`, input ที่เป็น combobox): fill คำที่ต้องการแล้วอ่านใหม่หนึ่งรอบ (ทาง fill + Enter ใน cmdk ติดในผลทดลอง)
4. option เลือกอยู่แล้ว (`chosen()`): ไม่ click ถ้า Baton เปิด list เองให้กด Escape ปิด ผลลัพธ์บอกว่าเลือกอยู่แล้ว
5. click option ด้วย locator ของ Playwright ผ่าน `#receipt` เดิม จึงได้การรอหน้านิ่ง, overlay และ timeline เหมือน action อื่น
6. เช็กว่าติด แล้วคืน receipt เดิมเพิ่มฟิลด์ `selected: "<ชื่อ option>"`

### เช็กว่าเลือกติดอย่างไร และถ้าไม่ติดบอกอะไร
ติดเมื่อข้อใดข้อหนึ่งจริง หลังหน้านิ่ง:
- option ยังแสดงอยู่และ `chosen()` เป็นจริง
- list ปิดแล้ว (option หายหรือปุ่ม `aria-expanded` ไม่ใช่ `true`) และข้อความในปุ่มมีชื่อ option (Radix และ shadcn แสดงค่าในปุ่ม ผลทดลอง: ปุ่มเปลี่ยนเป็น "Paid" และ "Garden")
- list ปิดแล้วแต่ปุ่มไม่แสดงค่า (เช่น filter ที่แสดงจำนวนแทน): นับว่าส่งแล้วแต่ยืนยันไม่ได้ บอกตรงๆ ใน receipt ด้วย `selected` และ `confirmed: false`

ไม่ติด (list ยังเปิด และ option ไม่ถูก mark): error รหัสใหม่ `not-selected` เช่น `clicked "Paid" in the list of [aria-label=Status], but the list is still open and "Paid" is not marked chosen. Take a snapshot before trying again.` ข้อความนี้แยกจาก effect-unknown เพราะรู้แล้วว่าหน้าไม่รับ

ไม่มีค่าที่ต้องการ: not-actionable พร้อมรายการค่าจาก `pickOption()` ใช้กับ `<select>` ด้วย แทนการรอ 3 s แล้วตอบ effect-unknown

### ทดสอบและวัดผล
- unit: `test/dropdown.test.js` สำหรับ `pickOption()` (ยก case จาก `widgets.test.ts` ของ hady พร้อมชื่อไทย) และข้อความ error ทุกแบบ
- e2e: `test/e2e/select.js` ตามรูปแบบ `test/e2e/act.js` บน fixture ที่เขียนเองไม่ใช้ CDN `test/e2e/fixtures/dropdowns.html` ซึ่งเลียนแบบ DOM ที่วัดได้วันนี้: ปุ่ม `role=combobox` + `aria-controls`, list ใน portal ที่ทำให้ส่วนอื่น `aria-hidden`, `data-state=checked`, cmdk ที่ `aria-selected` คือ highlight, option ที่ click ซ้ำแล้วล้างค่า, animation ตอนเปิด, list 60 ค่าที่ต้องเลื่อน, list ที่ไม่รับ click, และ `<select>` ธรรมดา แต่ละแถวต้องเห็นค่าใน `window.picked`
- ของจริง: รันหน้า esm.sh แบบเดียวกับวันนี้อีกครั้ง (Radix Select 2.2.5, Popover 1.1.14 + cmdk 1.1.1) เป็นการเช็กด้วยมือก่อน merge ไม่เข้า CI เพราะพึ่งเน็ต
- bench: เพิ่ม scenario "custom dropdown" ใน `bench/site.ts` และ `bench/suite.ts` ข้าง "select + checkbox + radio" (`bench/suite.ts:133`) เทียบกับ agent-browser

ตัวเลขก่อนและหลัง (ก่อน = วัดวันนี้):
- `selectOption` ครั้งแรกบน custom dropdown ติด: ก่อน 0/6 แบบ → เป้า 6/6
- call ต่อการเลือกหนึ่งค่า: ก่อน 3 (click, snapshot, click) → เป้า 1
- เวลา: ก่อน 491–496 ms สำหรับสอง click ไม่รวม snapshot → เป้าไม่เกินนี้ในหนึ่ง call
- ค่าที่ไม่มีใน `<select>`: ก่อนรอ 3,140 ms แล้ว effect-unknown → เป้าตอบทันทีพร้อมรายการค่า
- เลือกค่าที่เลือกอยู่แล้วใน cmdk แบบ shadcn: ก่อนค่าถูกล้าง → เป้าค่าคงเดิม
- `<select>` เดิม: 183–189 ms ต้องไม่ช้าลง และ test เดิมใน `test/timeline.test.js` กับ bench "select + checkbox + radio" ต้องผ่านเหมือนเดิม

ผลที่วัดได้ (9 ธ.ค. หลัง review รอบ 4; ก่อน = 434aa2a, หลัง = branch นี้ บน Chrome ตัวเดียวกัน สลับรันกัน):
- ครั้งแรกติด: หน้า esm.sh 11/11 แถว (6 แบบในแผน + เลือกอยู่แล้วทั้ง cmdk และ Radix, ไทยบางส่วนของชื่อ, ปุ่ม Save, ค่าที่ไม่มี) สองรอบติด; fixture `select.js` 45/45 (ก่อน 7/21) รวม MUI Autocomplete และ Headless UI Listbox
- call ต่อการเลือก: 3 → 1
- เกณฑ์เวลา: 491–496 ms ของ "ก่อน" วัดคนละช่วงและคนละ load กับรอบนี้ ตัวเลขเดี่ยวขึ้นลงตาม load ของเครื่อง จึงใช้การสลับรันโค้ดก่อนกับหลังบน Chrome และ load เดียวกันเป็นเกณฑ์: หนึ่ง call ต้องเร็วกว่าสอง click ของโค้ดก่อน (เจ้าของรับเกณฑ์นี้ 9 ธ.ค.)
- เวลาต่อการเลือกบนหน้า esm.sh 36 ครั้งต่อแบบ load 7–10: cmdk median 471 ms (p25 458, p75 487), Radix median 480 ms (p25 459, p75 562); สลับรันกับโค้ดก่อนที่ load 10–13: หนึ่ง call 497/504 ms เทียบสอง click 580/600 ms; รอบสุดท้ายหลังแก้ aria-disabled และ navigation (load 11–17): หนึ่ง call Radix 489 ms, cmdk 480 ms เทียบสอง click 503/514 ms
- receipt ไม่นับ popup ที่ปิดแล้วแต่ยังเล่น animation ออก (`CLOSED_POPUP` ใน `src/popup.js` ใช้ร่วมกันใน readView, การรอหน้านิ่ง และ dropdown) จึงไม่รอเพิ่ม 150 ms ตอน Radix ถอด popover (settle เกิน 200 ms: 0 จาก 72 ครั้ง) ส่วน trigger, Collapsible และ Tooltip trigger ที่ `data-state=closed` ยังนับการเปลี่ยนแปลงตามปกติ
- ค่าที่ไม่มีใน `<select>`: ก่อน 10.2 s แล้ว effect-unknown → 0.56–0.68 s not-actionable พร้อมรายการค่า (รอ option ที่ fetch มาช้า 0.5 s; ส่ง `timeout` เองจะรอตามนั้น)
- option ที่ disabled ใน `<select>` (รวม optgroup ที่ disabled และ `aria-disabled="true"` ที่ option หรือ optgroup; ถ้า aria-disabled อยู่ที่ `<select>` หรือสูงกว่า ปล่อยให้ Playwright รอจน enable เหมือน `disabled`): ก่อน 10.1–10.7 s effect-unknown → not-actionable ใน 0.6–0.7 s
- pick ที่เริ่มโหลดหน้าใหม่ซึ่งช้ากว่า timeout: ก่อนได้ not-actionable "could not click" ทั้งที่ click ลงแล้ว → `selected` + `confirmed: false` ใน 2.3 s (timeout 2 s)
- เลือกค่าที่เลือกอยู่แล้วใน cmdk: ค่าคงเดิม และได้ `unchanged: true`
- `<select>` เดิม 96 ครั้งต่อฝั่ง: median 180 → 176 ms (p25 172 → 170); รอบสุดท้าย 175 → 178 ms ไม่เกิน 183
- bench (n=5): "select + checkbox + radio" 5/5 → 5/5, 2,294 → 2,045 ms (load 8.9–11 กับ 6.3–8.2); "custom dropdown" 0/5 → 5/5 (2,229 ms รวม snapshot และ review)

### ขั้นที่สั่งทำ (4 commit)
1. error ที่ถูกต้องก่อน ไม่เปลี่ยนพฤติกรรม: "not a <select>" และค่าที่ไม่มีใน `<select>` เป็น not-actionable พร้อมคำแนะนำและรายการค่า (`#explain` ที่ `src/runtime.js:1350` และ `selectOption` ที่ `:1782`), `pickOption()` ใน `src/dropdown.js` พร้อม unit test
2. fixture `test/e2e/fixtures/dropdowns.html` และ `test/e2e/select.js` ที่แถว custom ยังล้ม (บันทึกผลก่อน)
3. ทางใหม่ของ `selectOption` ใน `src/dropdown.js` เรียกจาก `src/runtime.js` ผ่าน `#act`/`#receipt` เดิม พร้อมรหัส `not-selected` ใน `EXIT_OF` ของ `src/errors.js` (exit เดียวกับ effect-unknown), `select.js` ผ่านทุกแถว และรันหน้า esm.sh ซ้ำ
4. เอกสาร: บรรทัด `selectOption` และรหัส error ใน `src/run.js:165` และ `:187`, `skill/SKILL.md:118` และ `:234`, scenario ใหม่ใน bench แล้วรัน before/after

ขนาด: กลาง (หลายไฟล์ ออกแบบนิ่งแล้ว) ต้องมี reviewer หนึ่งตัว

### ความเสี่ยง
- dropdown ที่ไม่มี `aria-controls` และเปิดหลายตัวพร้อมกัน อาจเลือกจาก list ผิดตัว: ใช้ list ที่มองเห็นตัวเดียวเท่านั้น ถ้ามีหลายตัวให้ error บอกให้ click เอง
- list แบบ virtual (option ไม่อยู่ใน DOM จนกว่าจะเลื่อน) จะไม่เจอค่า: ทางพิมพ์ในข้อ 3 ช่วยได้เมื่อมีช่องค้นหา ไม่เช่นนั้น error ต้องบอกว่า list อาจโหลดเพิ่มเมื่อเลื่อน
- Escape ตอนค่าเลือกอยู่แล้วอาจปิด dialog ที่ครอบอยู่ ถ้า list ปิดไปก่อน: กด Escape เฉพาะเมื่อ list ยังเปิดและ Baton เปิดเอง
- กฎ "ติด" อาจผิดกับ widget ที่ไม่ใช้ทั้ง `data-state` และ `aria-*` (เช่น ant-select ที่ hady เจอ): ตกไปที่ `confirmed: false` ไม่ตอบว่าติดแบบเดาๆ
- `selectOption` เคยเป็น action ที่ไม่ click เลย: script เดิมที่เรียกกับ `<select>` ไม่กระทบ ส่วน script ที่เคยได้ error บน custom dropdown จะเริ่ม click จริง ซึ่งคือสิ่งที่ต้องการ

## หน้าที่กำลังโหลดไปยัง server ที่ไม่ตอบ (พบตอน phase 9, แก้ 10 ธ.ค.)

### อาการและต้นเหตุ
click ที่พาหน้าไปยัง server ที่รับ connection แล้วไม่ตอบ: action ตอบ effect-unknown ตอนหมด timeout, คำสั่งถัดไปใน run เดียวกัน (`evaluate`, `snapshot`) รอไม่มีที่สิ้นสุดจน script หมดเวลา และ `baton run` ครั้งถัดไปพังที่ `connectOverCDP: Timeout 15000ms` จนกว่าจะปิดแท็บนั้น

ต้นเหตุอยู่ที่ Chrome ไม่ใช่ Playwright (วัดด้วย CDP ล้วน ไม่มี Playwright, Chrome 158): ระหว่างที่ top frame รอ document ใหม่ Chrome กักทุกคำสั่งที่ต้องส่งถึง renderer ของหน้านั้น (`Runtime.evaluate`, `Page.enable`, `Page.getFrameTree` ไม่ตอบ) จนกว่า document ใหม่จะ commit ส่วนคำสั่งที่ฝั่ง browser ตอบเอง (`Page.getNavigationHistory`, `Target.getTargetInfo`, `Page.stopLoading`) ยังตอบทันที event `Page.frameStartedNavigating` และ `Network.*` ของ document นั้นยังมาครบ `Page.stopLoading` ปล่อยคำสั่งที่ค้างและหน้าเดิมตอบได้ทันที iframe ที่โหลดไม่เสร็จไม่ทำให้หน้าหลักถูกกัก Playwright `connectOverCDP` รอ `Page.enable` ของทุกหน้า จึงค้างทั้ง run

### แก้
- `NextDocument` (`src/settle.js`) ติดตามว่า top frame กำลังโหลด document ใหม่อยู่ไหม จาก `Page.frameStartedNavigating` จนถึง response, load fail หรือ `Page.frameNavigated` ไม่นับ iframe และ navigation ในหน้าเดิม
- receipt: action ที่ส่ง input แล้วเริ่มโหลดหน้าที่ยังไม่มาเมื่อหมด timeout ได้ `loading: "<url>"` แทน effect-unknown (`selectOption` ที่ pick แล้วหน้าโหลดค้างก็ได้ `loading` ด้วย)
- คำสั่งอื่นบนหน้าที่กำลังโหลดรอ document ใหม่จนครบ timeout ของคำสั่งนั้น (ค่าเริ่ม 10 s, `waitForLoadState` 30 s) นับจากตอนเริ่มโหลด แล้ว error รหัสใหม่ `page-loading` บอกให้ `waitForURL()` หรือ `goto()` ส่วน `url()`, `goto()`, `reload()`, `waitForURL()`, `waitForEvent()`, `close()` ไม่รอ เพราะ Chrome ตอบได้ (`waitForEvent("download")` ใช้ top frame แทนการถาม frame tree ที่ถูกกัก)
- `baton run`: ถ้า connect ยังไม่เสร็จใน 2 s ให้ดูหน้าของ space ที่ไม่มี run ถือ lease และผู้ใช้ไม่ได้ถือ หน้าไหนไม่ตอบ `Runtime.evaluate` ใน 1 s ให้ `Page.stopLoading` บอกหน้าเดิมว่าไม่มี run ดูแลแล้ว (dialog shim, overlay) และพิมพ์บรรทัด `[baton]` บอก space, หน้า และ URL ที่หน้ายังแสดง (ตัด query ออก) หน้าของ run อื่นที่กำลังรอ server ช้า แท็บที่ adopt มา และแท็บของผู้ใช้ไม่ถูกหยุด connect รอเหมือนเดิม (connect ปกติใช้ 3–7 ms เมื่อไม่มีแท็บ และ 30–39 ms เมื่อมี 20 แท็บ)

### ผลวัด (10 ธ.ค., scratch Chrome 158 บน `$TWIN_PORT`)
- e2e `test/e2e/loading.js`: ก่อนแก้ 0/6 (step แรกค้างจน run หมด 40 s, run ถัดไปทุกตัวพังที่ connect 15 s) → หลังแก้ 6/6 แล้วเพิ่มแถวจาก review รอบ 1 เป็น 9/9: `goto()` ที่ค้างบอก URL ที่หน้ายังแสดง, `waitForEvent("download")` และ `waitForLoadState()` ไม่ค้าง, run ที่เริ่มระหว่างที่ run อื่นรอ server ช้า 4 s ไม่หยุดโหลดของ run นั้น (run นั้นได้ `url` ไปหน้าช้าครบ และ run ใหม่ต่อได้ใน 4.1 s)
- click ไปหน้าที่ไม่ตอบ timeout 3 s: ก่อน effect-unknown ที่ 3.27 s และ run ถัดไปต่อไม่ได้ → `loading` ที่ 3.17–3.23 s; timeout ค่าเริ่ม: `loading` ที่ 10.2 s
- run ถัดไปทันที: ก่อนพังที่ 15 s → ต่อได้และอ่านหน้าได้ใน 3.2–4 s (รอ 2 s + เช็กแท็บ 1 s)
- หน้าที่มี iframe โหลดไม่เสร็จ: click ได้ receipt ปกติใน 252–265 ms ไม่มี `loading`, run ถัดไปไม่หยุดอะไร 224–286 ms
- คงไว้: `select.js` 50/50, `act.js` 25/25, หน้า esm.sh 11/11 (Radix 499 ms, cmdk 463 ms)
- เวลา action บนหน้าปกติ สลับรันโค้ดก่อน (bad5c9f) กับหลังบน Chrome เดียวกัน 12 รอบต่อฝั่ง สองชุด (load 3.4–7.8), median ก่อน → หลัง:

| action | ชุด 1 | ชุด 2 |
|---|---|---|
| goto | 178 → 179 ms | 175 → 180 ms |
| click | 283 → 277 ms | 273 → 282 ms |
| click ที่ submit form | 251 → 251 ms | 251 → 252 ms |
| click ลิงก์ไปหน้าอื่น | 268 → 273 ms | 266 → 267 ms |
| fill | 18 → 18 ms | 18 → 16 ms |
| press | 181 → 181 ms | 181 → 180 ms |
| selectOption `<select>` | 187 → 186 ms | 186 → 189 ms |
| snapshot (หลัง action) | 20 → 26 ms | 21 → 22 ms |
| evaluate | 2 → 3 ms | 2 → 2 ms |
| ทั้ง run | 1,759 → 1,784 ms | 1,768 → 1,803 ms |

median ของฝั่งหลังอยู่ในช่วง p25–p75 ของฝั่งก่อน ยกเว้นสองค่า: snapshot ชุด 1 (26 ms, ก่อน p75 25) และทั้ง run ชุด 2 (1,803 ms, ก่อน p75 1,781) ชุดอีกชุดของทั้งสองแถวไม่ต่าง จึงวัดแยกซ้ำ: snapshot 200 ครั้งต่อฝั่ง median 3.9 → 4.0 ms (p25 3.4 → 3.2, p75 4.6 → 4.7); `baton run` เปล่า 20 ครั้งต่อฝั่ง median 331 → 350 ms (p25 292 → 291, p75 395 → 363) ไม่พบว่าช้าลง
- โค้ดสุดท้ายหลัง review รอบ 2 (ชุด 3, 12 รอบต่อฝั่ง, load 2.7–3.4) median ก่อน → หลัง: goto 178 → 174, click 287 → 282, click submit 251 → 253, click ลิงก์ 269 → 276, fill 15 → 21, press 178 → 182, selectOption 184 → 187, snapshot 23 → 26, evaluate 2 → 3, ทั้ง run 1,817 → 1,825 ms; fill กับ click วัดแยกซ้ำ 200 ครั้งต่อฝั่ง: fill 15.3 → 14.9 ms (p25 11.3 → 10.4, p75 18.0 → 17.7), click 243.0 → 239.8 ms ไม่พบว่าช้าลง
- โค้ดสุดท้าย: `loading.js` 10/10 (timeline บันทึก `loading` ของ click แล้ว โดยตัด query ออกเหมือน url), `select.js` 50/50, `act.js` 25/25, หน้า esm.sh 11/11, `npm test` 351 ผ่าน 0 พัง (ข้าม 18 ที่ต้องเปิด Chrome); `BATON_E2E_PORT` กับ `test/browser.test.js` 10/10

### ยังเปิดอยู่
- หยุดโหลดตอน connect คือการตัด response ที่ยังไม่มา ถ้าเป็น submit ที่ server รับไปแล้วแต่ตอบช้ากว่า 2 s หลัง run ก่อนจบ หน้าจะกลับมาเป็นหน้าเดิม agent ต้องเช็กผลจากรายการของเว็บก่อนส่งซ้ำ (บรรทัด `[baton]` และ `loading` ใน receipt บอกไว้แล้ว)
- แท็บของผู้ใช้ หรือหน้าของ space ที่ run อื่นถือ ที่โหลดไปยัง server ที่ไม่ตอบเลย ยังทำให้ connect หมดเวลา 15 s เหมือนก่อนแก้ (ตั้งใจไม่หยุดของที่คนอื่นอาจรออยู่)
- เกณฑ์ "space ที่ไม่มีใครถือ" กว้างกว่า "หน้าที่ run ก่อนทิ้งไว้ตอนกำลังโหลด": ถ้าผู้ใช้คลิกลิงก์ในหน้าของ space ที่ว่างอยู่ (ไม่รวมแท็บที่ adopt มา) ไปยัง server ที่ช้าเกิน 3 s ระหว่างที่ run อื่นกำลัง connect โหลดนั้นจะถูกหยุด ทางที่ตรงกว่า: `_detach` บันทึกหน้าที่ยังโหลดอยู่ตอนจบ run ลง space record แล้ว `stopHeldLoads` หยุดเฉพาะหน้าที่บันทึกไว้
- `waitForLoadState()` นับเวลารอจากตอนเริ่มโหลด ไม่ใช่ตอนเรียก หลัง receipt ได้ `loading` แล้วเรียกทันทีจึงได้ `page-loading` เลย (ข้อความบอกให้ใช้ `waitForURL()` ซึ่งนับจากตอนเรียก)
- หน้าที่ Baton เริ่มผูก (bind) ครั้งแรกระหว่างที่มันกำลังโหลดหน้าที่ไม่ตอบ ภายใน run เดียวกัน ยังรอได้ไม่มีกำหนด เพราะคำสั่งตั้งค่าของ Baton เองถูกกักก่อนจะรู้ว่ากำลังโหลด ช่องนี้แคบ (หน้าต้องเริ่มโหลดเองหลัง connect และก่อนถูกใช้ครั้งแรก)
