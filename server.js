// Máy chủ đặt phòng v14 – Quán ăn gia đình Về Nguồn (không cần cài gói ngoài)
// Bổ sung: Tách biệt "Nhân viên booking" (người nhận đặt) và "Nhân viên thao tác" (người nhập trên hệ thống)
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib');
const PORT = +process.env.PORT || 3000;
const DIR = process.env.DATA_DIR || __dirname;
const DATA = path.join(DIR, 'data.json'), PUB = path.join(__dirname, 'public');
const APP_VERSION = 14;
const PASS = { staff: process.env.STAFF_PASSWORD || '1234', admin: process.env.ADMIN_PASSWORD || 'quanly123' };

const ROOMS = [
  ...Array.from({ length: 15 }, (_, i) => ({ name: `PHÒNG ${i + 1}`, n: i + 1, min: 3, max: 10 })),
  ...Array.from({ length: 4 }, (_, i) => ({ name: `PHÒNG ${i + 16}`, n: i + 16, min: 3, max: 20, pref: 12 })),
];
const ACTIVE = ['Đã đặt', 'Đang hoạt động'], SESS = new Map();
const IDLE_MS = 20 * 60000; // tự đăng xuất nếu không thao tác quá 20 phút

// ---------- Dữ liệu ----------
const blank = () => ({
  bookings: [],
  history: [],
  notes: [],
  seq: 1,
  settings: { hold: 1, maxUsers: 10, rooms: {}, theme: {}, lock: 'all', maint: false, maintMsg: '' }
});
let db = blank();
try {
  if (fs.existsSync(DATA)) db = { ...blank(), ...JSON.parse(fs.readFileSync(DATA, 'utf8')) };
} catch (e) { console.error('Lỗi đọc data.json:', e.message); }
db.settings = { ...blank().settings, ...(db.settings || {}) };

let wt = null;
const save = () => {
  clearTimeout(wt);
  wt = setTimeout(() => {
    try { fs.writeFileSync(DATA, JSON.stringify(db, null, 2)); }
    catch (e) { console.error('Lỗi lưu:', e.message); }
  }, 200);
};
const note = t => {
  db.notes.push({ id: db.seq++, t: Date.now(), text: t });
  if (db.notes.length > 80) db.notes.splice(0, db.notes.length - 80);
};

// ---------- Thời gian Việt Nam (UTC+7) ----------
const vn = (d = new Date()) => new Date(d.getTime() + 7 * 3600000).toISOString();
const today = () => vn().slice(0, 10);
const nowHM = () => vn().slice(11, 16);
const toMin = t => { const [h, m] = String(t || '0:0').split(':').map(Number); return h * 60 + m; };
const diffM = (d1, t1, d2, t2) => Math.round((Date.parse(`${d2}T${t2}:00Z`) - Date.parse(`${d1}T${t1}:00Z`)) / 60000);
const validD = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d + 'T00:00:00Z'));
const validT = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);

// ---------- Quy tắc phòng ----------
const rooms = () => ROOMS.map(r => {
  const c = (db.settings.rooms || {})[r.name] || {};
  const min = Math.max(1, +c.min || r.min), max = Math.max(min, +c.max || r.max);
  return { ...r, min, max, pref: r.pref ? Math.min(max, Math.max(min, r.pref)) : 0, off: !!c.off, lock: !!c.lock };
});
const byOrder = () => [...rooms()].sort((a, b) => a.max - b.max || a.n - b.n);
const level = (r, g) => r.off ? 'off' : g > r.max ? 'over' : g >= r.min ? 'ok' : r.huge ? 'manager' : 'warn';
const isFree = (date, rn, exId) => !(rooms().find(r => r.name === rn) || {}).off && !db.bookings.some(b => b.id !== exId && !b.stack && b.room === rn && b.date === date && ACTIVE.includes(b.status));
const findRoom = (date, g, exId) => byOrder().find(r => isFree(date, r.name, exId) && level(r, g) === 'ok') || null;
const who = b => b.name || (b.walkin ? 'Khách đến thẳng' : '(không tên)');

// ---------- Tự động mỗi 15 giây ----------
const autoRoom = b => {
  if (b.status !== 'Hàng chờ' || b.date !== today() || !b.timed) return null;
  const d = diffM(today(), nowHM(), b.date, b.time);
  return d >= 0 && d <= 20 ? findRoom(b.date, b.guests, b.id) : null;
};

function tick() {
  const td = today(), hm = nowHM(), holdM = (Number(db.settings.hold) || 1) * 60;
  let ch = false;
  for (const b of db.bookings) {
    if (b.status === 'Đã đặt') {
      const m = b.date < td ? 9999 : b.date === td ? toMin(hm) - toMin(b.time) : -1;
      if (m >= holdM + (b.extra || 0)) {
        b.status = 'Quá hạn';
        b.expiredAt = vn();
        ch = true;
        note(`⏰ Tự hủy ${b.room} (${who(b)}, ${b.time}) do quá ${db.settings.hold}h chưa nhận phòng.`);
      }
    }
    if (b.status === 'Hàng chờ') {
      if (b.date < td) { b.status = 'Hủy'; ch = true; continue; }
      if (b.date === td && b.timed && toMin(hm) - toMin(b.time) >= 60 + (b.wExtra || 0)) {
        b.status = 'Hủy';
        ch = true;
        note(`⌛ Hết 1h chờ khách "${who(b)}" (${b.time}) → đã hủy khỏi hàng chờ.`);
        continue;
      }
      const r = autoRoom(b);
      if (r) {
        b.room = r.name;
        b.status = 'Đã đặt';
        ch = true;
        note(`✅ Tự xếp khách chờ "${who(b)}" (${b.guests} khách, ${b.time}) vào ${r.name}.`);
      }
    }
  }
  if (ch) save();
}
setInterval(tick, 15000);

function alerts() {
  const td = today(), hm = nowHM(), out = [];
  for (const b of db.bookings) {
    if (b.stack && b.status === 'Đang hoạt động' && b.date === td && toMin(hm) >= toMin(b.out))
      out.push({ key: 'out-' + b.id, kind: 'out', pri: true, bid: b.id, text: `🚨 ĐẾN GIỜ CHECK-OUT ${b.room} (ghép): "${who(b)}" đã hết giờ ${b.out} – trả phòng cho khách đặt sau!` });
    if (b.status === 'Đã đặt' && b.date === td && toMin(hm) >= toMin(b.time)) {
      const rem = Math.max(0, Math.round((Number(db.settings.hold) || 1) * 60 - (toMin(hm) - toMin(b.time)) + (b.extra || 0)));
      out.push({ key: 'arr-' + b.id, kind: 'arrive', bid: b.id, text: `⏰ ĐẾN GIỜ: ${b.room} – khách "${who(b)}" (${b.time}, NV đặt: ${b.ownerName}${b.operatorName && b.operatorName !== b.ownerName ? ' · NV thao tác: ' + b.operatorName : ''}) đã đến chưa? (còn ${rem} phút trước khi tự hủy)` });
    }
    if (b.status === 'Hàng chờ' && b.date === td) {
      const due = !b.timed && (toMin(hm) - toMin(b.cHM || hm) >= 60 + (b.wExtra || 0)), r = findRoom(td, b.guests, b.id);
      if (due || r) out.push({
        key: (due ? 'wd-' : 'wr-') + b.id,
        kind: r ? 'room' : 'wait',
        due,
        timed: b.timed,
        bid: b.id,
        room: r && r.name,
        text: (due ? `⌛ Khách chờ "${who(b)}" (${b.guests} khách) đã chờ 1 giờ. ` : '') + (r ? `🏠 Có phòng trống ${r.name} phù hợp cho "${who(b)}" (${b.guests} khách${b.timed ? ', ' + b.time : ''}).` : '')
      });
    }
  }
  return out;
}

// ---------- Xuất Excel (.xlsx thật, không cần thư viện) ----------
function makeXlsx(rows) {
  const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const col = i => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + (i % 26));
  const xmlRows = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => typeof v === 'number'
    ? `<c r="${col(ci)}${ri + 1}" s="${ri === 0 ? 1 : 0}"><v>${v}</v></c>`
    : `<c r="${col(ci)}${ri + 1}" t="inlineStr" s="${ri === 0 ? 1 : 0}"><is><t>${esc(v)}</t></is></c>`).join('')}</row>`).join('');
  const files = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/contentTypes"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Lich su dat phong" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    'xl/styles.xml': '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD9E1F2"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf/><xf fontId="1" fillId="1" applyFont="1" applyFill="1"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="1" width="7"/><col min="2" max="2" width="12"/><col min="3" max="3" width="16"/><col min="4" max="4" width="24"/><col min="5" max="5" width="22"/><col min="6" max="6" width="22"/><col min="7" max="7" width="16"/></cols><sheetData>${xmlRows}</sheetData></worksheet>`
  };
  const T = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = (c & 1) ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; T[i] = c; }
  const crc = b => { let c = -1; for (const x of b) c = T[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const lh = [], cd = []; let off = 0;
  for (const [name, content] of Object.entries(files)) {
    const nb = Buffer.from(name), dbuf = Buffer.from(content), raw = zlib.deflateRawSync(dbuf), c = crc(dbuf);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(c, 14); h.writeUInt32LE(raw.length, 18); h.writeUInt32LE(dbuf.length, 22); h.writeUInt16LE(nb.length, 26);
    lh.push(h, nb, raw);
    const d = Buffer.alloc(46); d.writeUInt32LE(0x02014b50, 0); d.writeUInt16LE(20, 4); d.writeUInt16LE(20, 6); d.writeUInt16LE(8, 10);
    d.writeUInt32LE(c, 16); d.writeUInt32LE(raw.length, 20); d.writeUInt32LE(dbuf.length, 24); d.writeUInt16LE(nb.length, 28); d.writeUInt32LE(off, 42);
    cd.push(d, nb); off += 30 + nb.length + raw.length;
  }
  const cdB = Buffer.concat(cd), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 8); e.writeUInt16LE(Object.keys(files).length, 10);
  e.writeUInt32LE(cdB.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...lh, cdB, e]);
}

// ---------- Giao diện đóng gói sẵn (kể cả khi thiếu thư mục public/) ----------
const EMBED = {
  '/index.html': `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Quán ăn gia đình Về Nguồn – Đặt phòng</title>
<link rel="manifest" href="/manifest.json">
<meta name="app-version" content="14">
<meta name="theme-color" content="#0f766e">
<link rel="icon" href="/icon-192.png">
<link rel="apple-touch-icon" href="/icon-192.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@600;700;800&display=swap" rel="stylesheet">
<style>
:root{
  --dk:#0f766e;
  --blue:#0284c7;
  --hd:#f1f5f9;
  --g:#10b981;
  --o:#f59e0b;
  --r:#ef4444;
  --ch:184px;
  --cw:195px;
  --bg:#f8fafc;
  --surface:#ffffff;
  --text:#0f172a;
  --muted:#64748b;
  --border:#e2e8f0;
  --radius:14px;
  --shadow-xs:0 1px 2px rgba(15,23,42,.04);
  --shadow-sm:0 4px 12px -2px rgba(15,23,42,.06),0 2px 4px -2px rgba(15,23,42,.04);
  --shadow-lg:0 20px 35px -10px rgba(15,23,42,.18),0 8px 16px -6px rgba(15,23,42,.08);
}

*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html{-webkit-text-size-adjust:100%}
body{
  margin:0;
  font-family:'Inter',-apple-system,BlinkMacSystemFont,sans-serif;
  font-size:14px;
  line-height:1.45;
  background:var(--bg);
  color:var(--text);
  overflow-x:hidden;
  -webkit-font-smoothing:antialiased;
  padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
}
[hidden]{display:none!important}

::-webkit-scrollbar{width:6px;height:6px}
::-webkit-scrollbar-track{background:transparent}
::-webkit-scrollbar-thumb{background:#cbd5e1;border-radius:99px}
::-webkit-scrollbar-thumb:hover{background:#94a3b8}

.brand{
  background:var(--surface);
  display:flex;
  align-items:center;
  gap:14px;
  padding:12px 24px;
  border-bottom:1px solid var(--border);
  box-shadow:var(--shadow-xs);
}
.brand img{
  height:52px;
  width:52px;
  object-fit:contain;
  border-radius:50%;
  border:2px solid #fef3c7;
  background:#fff;
  box-shadow:0 2px 8px rgba(0,0,0,.06);
  flex-shrink:0;
}
.brand-text{display:flex;flex-direction:column;gap:2px}
.brand h1{
  margin:0;
  font-family:'Plus Jakarta Sans',sans-serif;
  font-size:clamp(16px,2.2vw,22px);
  font-weight:800;
  color:var(--text);
  letter-spacing:-0.02em;
  line-height:1.2;
}
.brand-sub{
  font-size:12px;
  color:var(--muted);
  font-weight:500;
}
.sp{flex:1}
#who{
  display:inline-flex;
  align-items:center;
  gap:8px;
  font-size:13px;
  font-weight:600;
  color:var(--text);
  background:#f1f5f9;
  border:1px solid var(--border);
  padding:6px 12px;
  border-radius:99px;
  text-align:right;
  line-height:1.25;
}
#who small{
  display:inline-block;
  font-size:11px;
  font-weight:600;
  color:var(--dk);
  background:#ccfbf1;
  padding:1px 7px;
  border-radius:99px;
  margin-left:4px;
}

nav{
  background:var(--dk);
  display:flex;
  align-items:center;
  gap:6px;
  padding:8px 24px;
  flex-wrap:wrap;
  box-shadow:0 2px 6px rgba(15,23,42,.08);
  position:sticky;
  top:0;
  z-index:15;
}
.tab{
  padding:8px 16px;
  border:0;
  border-radius:10px;
  background:rgba(255,255,255,.12);
  color:rgba(255,255,255,.92);
  font-family:'Inter',sans-serif;
  font-size:13px;
  font-weight:600;
  letter-spacing:.01em;
  cursor:pointer;
  transition:all .18s ease;
  display:inline-flex;
  align-items:center;
  gap:6px;
}
.tab:hover{background:rgba(255,255,255,.22);color:#fff}
.tab.on{
  background:#fff;
  color:var(--dk);
  font-weight:700;
  box-shadow:0 2px 8px rgba(0,0,0,.12);
}
.bdg{
  background:var(--r);
  color:#fff;
  border-radius:99px;
  padding:1px 7px;
  font-size:11px;
  font-weight:700;
  margin-left:2px;
}

main{
  max-width:1640px;
  margin:0 auto;
  padding:18px 24px 32px;
}

.bar{
  background:var(--surface);
  border:1px solid var(--border);
  border-radius:var(--radius);
  padding:10px 14px;
  display:flex;
  gap:10px;
  align-items:center;
  flex-wrap:wrap;
  margin-bottom:16px;
  box-shadow:var(--shadow-xs);
}

.btn{
  padding:8px 14px;
  border:1px solid transparent;
  border-radius:10px;
  background:var(--dk);
  color:#fff;
  cursor:pointer;
  font-family:'Inter',sans-serif;
  font-weight:600;
  font-size:13px;
  line-height:1.2;
  display:inline-flex;
  align-items:center;
  justify-content:center;
  gap:6px;
  transition:all .15s ease;
  box-shadow:0 1px 2px rgba(0,0,0,.06);
}
.btn:hover{filter:brightness(1.06);transform:translateY(-1px)}
.btn:active{transform:translateY(0)}
.btn.g{background:var(--g);color:#fff}
.btn.o{background:var(--o);color:#fff}
.btn.r{background:var(--r);color:#fff}
.btn.w{
  background:#fff;
  color:#334155;
  border:1px solid #cbd5e1;
  box-shadow:none;
}
.btn.w:hover{background:#f8fafc;border-color:#94a3b8;color:#0f172a}

input,select,textarea{
  font-family:'Inter',sans-serif;
  font-size:13px;
  padding:8px 11px;
  border:1px solid #cbd5e1;
  border-radius:10px;
  background:#fff;
  color:var(--text);
  max-width:100%;
  transition:border-color .15s,box-shadow .15s;
}
input:focus,select:focus,textarea:focus{
  outline:none;
  border-color:var(--dk);
  box-shadow:0 0 0 3px rgba(15,118,110,.14);
}
input[type=date].d{
  font-size:14px;
  font-weight:700;
  background:#fefce8;
  border-color:#fde047;
  color:#854d0e;
  cursor:pointer;
}
input[type=checkbox]{width:16px;height:16px;accent-color:var(--dk);cursor:pointer;vertical-align:middle}
input[type=color]{padding:2px;width:44px;height:32px;border-radius:8px;cursor:pointer}

#cnt,#hs{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
.chip{
  background:#f8fafc;
  border:1px solid var(--border);
  border-radius:99px;
  padding:5px 12px;
  font-size:12px;
  font-weight:600;
  color:#334155;
  display:inline-flex;
  align-items:center;
  gap:6px;
}
.dot{display:inline-block;width:9px;height:9px;border-radius:50%}
.dot.g{background:var(--g)}.dot.o{background:var(--o)}.dot.r{background:var(--r)}.dot.x{background:#94a3b8}

.wrap{
  display:flex;
  gap:16px;
  align-items:flex-start;
}
.wrap>*{min-width:0}

.big{
  width:118px;
  flex:none;
  background:var(--surface);
  border:1px solid var(--border);
  border-radius:var(--radius);
  text-align:center;
  overflow:hidden;
  box-shadow:var(--shadow-sm);
}
.big div:first-child{
  background:var(--dk);
  color:#fff;
  font-family:'Plus Jakarta Sans',sans-serif;
  font-size:12px;
  font-weight:700;
  letter-spacing:.08em;
  padding:8px 6px;
}
.big div:last-child{
  font-family:'Plus Jakarta Sans',sans-serif;
  font-size:48px;
  font-weight:800;
  color:var(--text);
  padding:16px 0 18px;
  line-height:1;
  background:linear-gradient(180deg,#fff 0%,#f8fafc 100%);
}

.grid{
  flex:1;
  display:grid;
  grid-template-columns:repeat(auto-fill,minmax(min(var(--cw,195px),46%),1fr));
  gap:12px;
}
.card{
  background:var(--surface);
  border:1px solid var(--border);
  border-radius:var(--radius);
  min-width:0;
  min-height:var(--ch,184px);
  display:flex;
  flex-direction:column;
  cursor:pointer;
  overflow:hidden;
  box-shadow:var(--shadow-xs);
  transition:transform .18s ease,box-shadow .18s ease,border-color .18s ease;
}
.card:hover{
  transform:translateY(-2px);
  box-shadow:var(--shadow-sm);
  border-color:#94a3b8;
}
.card .h{
  background:var(--hd);
  color:#0f172a;
  font-family:'Plus Jakarta Sans',sans-serif;
  font-weight:800;
  font-size:13px;
  padding:8px 10px;
  border-bottom:1px solid var(--border);
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:4px;
}
.nvb{
  font-family:'Inter',sans-serif;
  font-size:10.5px;
  font-weight:700;
  background:#fff;
  color:var(--dk);
  border:1px solid #cbd5e1;
  border-radius:99px;
  padding:2px 7px;
  cursor:pointer;
  white-space:nowrap;
}
.nvb:hover{background:#f0fdfa;border-color:var(--dk)}

.sl{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;flex:1;scrollbar-width:none}
.sl::-webkit-scrollbar{display:none}
.slide{min-width:100%;scroll-snap-align:start;display:flex;flex-direction:column}

.card .s{
  color:#fff;
  text-align:center;
  font-weight:700;
  font-size:11px;
  letter-spacing:.04em;
  padding:4px 8px;
  text-transform:uppercase;
}
.card .b{
  padding:10px;
  font-size:12.5px;
  line-height:1.45;
  flex:1;
  white-space:pre-wrap;
  word-break:break-word;
  color:#1e293b;
}

.TRONG{border-color:#bbf7d0}
.TRONG .s{background:var(--g)}
.TRONG .b{background:#f0fdf4;color:#166534}

.DAT{border-color:#fde68a}
.DAT .s{background:var(--o)}
.DAT .b{background:#fffbeb;color:#78350f}

.CO{border-color:#fecaca}
.CO .s{background:var(--r)}
.CO .b{background:#fef2f2;color:#7f1d1d}

.ST .s{background:#7c3aed}
.ST .b{background:#f5f3ff;color:#4c1d95}

.OFF{border-color:#cbd5e1}
.OFF .s{background:#64748b}
.OFF .b{background:#f1f5f9;color:#475569}

@keyframes bl{0%,100%{background:#dc2626;color:#fff}50%{background:#facc15;color:#7f1d1d}}
@keyframes bo{0%,100%{box-shadow:0 0 0 2px #dc2626}50%{box-shadow:0 0 0 2px #facc15}}
.late .s{animation:bl 1s infinite}
.late{animation:bo 1s infinite}

.side{
  width:315px;
  flex:none;
}
.box{
  background:var(--surface);
  border:1px solid var(--border);
  border-radius:var(--radius);
  margin-bottom:14px;
  overflow:hidden;
  box-shadow:var(--shadow-xs);
}
.box h3{
  margin:0;
  padding:10px 14px;
  background:linear-gradient(135deg,#f59e0b 0%,#ea580c 100%);
  color:#fff;
  font-family:'Plus Jakarta Sans',sans-serif;
  font-size:13px;
  font-weight:700;
  letter-spacing:.01em;
}
.box .i{
  padding:11px 13px;
  border-top:1px solid #f1f5f9;
  font-size:12.5px;
  line-height:1.5;
  color:#334155;
}
.box .i:first-of-type{border-top:0}
.box .i select{
  width:100%;
  margin:7px 0 6px;
  padding:6px 9px;
  font-size:12px;
  background:#f8fafc;
}
.box .i .btn{padding:6px 11px;font-size:12px}

#mng,#hist{overflow-x:auto}
table{
  border-collapse:separate;
  border-spacing:0;
  width:100%;
  background:var(--surface);
  border:1px solid var(--border);
  border-radius:var(--radius);
  overflow:hidden;
  box-shadow:var(--shadow-xs);
}
#mng table,#hist table{min-width:900px}
th{
  background:#f1f5f9;
  color:#334155;
  font-family:'Plus Jakarta Sans',sans-serif;
  font-size:12px;
  font-weight:700;
  text-transform:uppercase;
  letter-spacing:.03em;
  padding:11px 12px;
  border-bottom:1px solid var(--border);
  text-align:center;
}
td{
  border-bottom:1px solid #f1f5f9;
  padding:10px 12px;
  text-align:center;
  font-size:13px;
  vertical-align:middle;
}
tr:last-child td{border-bottom:0}
tbody tr:hover{filter:brightness(.985)}
td.l{text-align:left}
td .btn{padding:5px 10px;font-size:12px;margin:2px;border-radius:8px}
td select{padding:5px 8px;font-size:12px;border-radius:8px}

.t-wait{background:#fefce8}
.t-dat{background:#fffbeb}
.t-co{background:#fef2f2}
.t-ex{background:#f8fafc;color:#64748b}

.al{
  background:var(--surface);
  border:1px solid #fed7aa;
  border-left:4px solid var(--o);
  border-radius:var(--radius);
  padding:13px 16px;
  margin-bottom:10px;
  box-shadow:var(--shadow-xs);
}
.al.pri{
  border-color:#fecaca;
  border-left:4px solid #dc2626;
  background:#fef2f2;
}
.row2{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
#ntf h3{
  font-family:'Plus Jakarta Sans',sans-serif;
  font-size:15px;
  color:var(--text);
  margin:20px 0 10px;
  display:flex;
  align-items:center;
  gap:10px;
}

#cfg .box{margin-bottom:16px}
#cfg .box h3{background:var(--dk)}
#cfg .box table{border:0;box-shadow:none;border-radius:8px;margin-bottom:10px}
#cfg .box table input[type=number]{width:74px;text-align:center}
#lockbar{
  background:#fef3c7;
  border:1px solid #f59e0b;
  color:#92400e;
  padding:10px 14px;
  border-radius:10px;
  margin-bottom:14px;
  font-weight:600;
  font-size:13px;
}

#modal{
  position:fixed;
  inset:0;
  background:rgba(15,23,42,.55);
  backdrop-filter:blur(4px);
  display:flex;
  align-items:center;
  justify-content:center;
  padding:14px;
  z-index:40;
}
#mb{
  background:var(--surface);
  border:1px solid var(--border);
  border-radius:18px;
  padding:20px 22px;
  width:460px;
  max-width:100%;
  max-height:92vh;
  overflow:auto;
  box-shadow:var(--shadow-lg);
}
#mb h2{
  margin:0 0 12px;
  padding-bottom:10px;
  border-bottom:1px solid var(--border);
  font-family:'Plus Jakarta Sans',sans-serif;
  font-size:17px;
  font-weight:800;
  color:var(--text);
}
#mb label{
  display:block;
  font-size:12px;
  font-weight:600;
  color:#475569;
  margin-top:10px;
  margin-bottom:4px;
}
#mb input,#mb select,#mb textarea{width:100%}
#mb .row{
  display:flex;
  gap:8px;
  flex-wrap:wrap;
  margin-top:16px;
  padding-top:12px;
  border-top:1px solid var(--border);
}
.hint{font-size:12px;color:#b45309;margin-top:4px;line-height:1.4}
.late-box{
  background:#fffbeb;
  border:1px solid #f59e0b;
  border-left:4px solid #dc2626;
  padding:10px 12px;
  border-radius:10px;
  margin:10px 0;
  font-size:13px;
}
.op-tag{
  display:inline-flex;
  align-items:center;
  gap:6px;
  background:#f0fdfa;
  border:1px solid #99f6e4;
  color:#0f766e;
  font-size:12px;
  font-weight:600;
  padding:6px 10px;
  border-radius:8px;
  margin-top:8px;
  width:100%;
}

#login{
  max-width:380px;
  margin:9vh auto;
  background:var(--surface);
  padding:32px 28px;
  border-radius:20px;
  border:1px solid var(--border);
  box-shadow:var(--shadow-lg);
  text-align:center;
}
#login img{
  width:96px;
  height:96px;
  object-fit:contain;
  border-radius:50%;
  border:3px solid #fef3c7;
  box-shadow:var(--shadow-sm);
}
#login h2{
  margin:12px 0 20px;
  font-family:'Plus Jakarta Sans',sans-serif;
  color:var(--text);
  font-size:20px;
  font-weight:800;
  line-height:1.3;
}
#login input{
  width:100%;
  margin-bottom:12px;
  padding:10px 13px;
  font-size:14px;
}
#login .btn{
  padding:11px 16px;
  font-size:14px;
  margin-top:4px;
}

#notes{position:fixed;top:0;left:0;right:0;z-index:50}
#notes div{
  background:#0f172a;
  color:#fff;
  padding:11px 18px;
  border-bottom:1px solid rgba(255,255,255,.15);
  display:flex;
  gap:12px;
  align-items:center;
  font-size:13px;
  font-weight:500;
  box-shadow:var(--shadow-sm);
}
#notes b{cursor:pointer;margin-left:auto;font-size:16px;opacity:.8}
#notes b:hover{opacity:1}

#pri{position:fixed;left:0;right:0;top:0;z-index:45}
#pri div{
  background:#dc2626;
  color:#fff;
  padding:10px 18px;
  display:flex;
  gap:12px;
  align-items:center;
  flex-wrap:wrap;
  font-weight:700;
  animation:bl 1s infinite;
}

#toast{
  position:fixed;
  bottom:22px;
  left:50%;
  transform:translateX(-50%);
  background:#0f172a;
  color:#fff;
  padding:10px 20px;
  border-radius:99px;
  font-size:13px;
  font-weight:600;
  box-shadow:var(--shadow-lg);
  z-index:60;
}

@media(max-width:960px){
  .wrap{flex-direction:column}
  .big{
    width:100%;
    display:flex;
    align-items:center;
    justify-content:center;
    gap:12px;
    padding:8px 14px;
  }
  .big div:first-child{border-radius:8px;padding:5px 12px;font-size:12px}
  .big div:last-child{font-size:28px;padding:0;background:none}
  .side{width:100%}
}
@media(max-width:640px){
  .brand{padding:10px 14px;gap:10px}
  .brand img{height:44px;width:44px}
  .brand-sub{display:none}
  nav{padding:8px 12px;gap:5px}
  .tab{padding:7px 11px;font-size:12px}
  main{padding:12px}
  input,select,textarea{font-size:16px}
  .btn{padding:9px 12px}
  #mb{padding:16px}
}
</style>
</head>
<body>
<div id="notes"></div><div id="pri"></div><div id="toast" hidden></div>
<div id="login" hidden>
  <img src="/logo.png" alt="Về Nguồn" onerror="this.src='data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 80 80%22><circle cx=%2240%22 cy=%2240%22 r=%2238%22 fill=%22%23FEF3C7%22/><circle cx=%2246%22 cy=%2228%22 r=%2210%22 fill=%22%23F59E0B%22/><path d=%22M8 56 Q 28 42, 48 54 T 76 50 L 76 76 L 8 76 Z%22 fill=%22%230F766E%22/></svg>'">
  <h2>QUÁN ĂN GIA ĐÌNH<br>VỀ NGUỒN</h2>
  <form id="lf">
    <input id="ln" placeholder="Họ và tên của bạn (vd: Nguyễn Văn A)" autocomplete="name">
    <input id="lp" type="password" placeholder="Mật khẩu">
    <button class="btn" style="width:100%">Đăng nhập hệ thống</button>
    <p id="le" style="color:#dc2626;font-size:13px;font-weight:500;margin:10px 0 0"></p>
  </form>
</div>

<div id="app" hidden>
  <div class="brand">
    <img src="/logo.png" alt="Logo Về Nguồn" onerror="this.src='data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 80 80%22><circle cx=%2240%22 cy=%2240%22 r=%2238%22 fill=%22%23FEF3C7%22/><circle cx=%2246%22 cy=%2228%22 r=%2210%22 fill=%22%23F59E0B%22/><path d=%22M8 56 Q 28 42, 48 54 T 76 50 L 76 76 L 8 76 Z%22 fill=%22%230F766E%22/></svg>'">
    <div class="brand-text">
      <h1>QUÁN ĂN GIA ĐÌNH VỀ NGUỒN</h1>
      <span class="brand-sub">Hệ thống điều phối phòng VIP &amp; đặt bàn trực tuyến</span>
    </div>
    <span class="sp"></span>
    <span id="who"></span>
    <button class="btn w" id="out">Đăng xuất</button>
  </div>

  <nav>
    <button class="tab" data-t="mng">QUẢN LÝ</button>
    <button class="tab on" data-t="board">ĐẶT PHÒNG</button>
    <button class="tab" data-t="hist">LỊCH SỬ</button>
    <button class="tab" id="tabcfg" data-t="cfg" hidden>CÀI ĐẶT</button>
    <button class="tab" data-t="ntf">THÔNG BÁO<span class="bdg" id="bdg" hidden>0</span></button>
  </nav>

  <main>
    <div id="lockbar" hidden></div>

    <!-- TAB: QUẢN LÝ -->
    <section id="mng" hidden>
      <div class="bar">
        <button class="btn o" id="newm">＋ ĐẶT PHÒNG / NHẬN KHÁCH</button>
        <button class="btn r" onclick="openWalk()">🚶 KHÁCH ĐẾN THẲNG</button>
        <input type="date" class="d" id="mday">
        <label style="display:inline-flex;align-items:center;gap:6px;font-weight:600;color:#334155;cursor:pointer">
          <input type="checkbox" id="mall"> Xem tất cả ngày
        </label>
      </div>
      <table>
        <thead>
          <tr>
            <th>Ngày</th>
            <th>Giờ</th>
            <th>Khách</th>
            <th>Số khách</th>
            <th>Phòng</th>
            <th>NV booking</th>
            <th>NV thao tác</th>
            <th>Ghi chú</th>
            <th>Trạng thái</th>
            <th>Thao tác</th>
          </tr>
        </thead>
        <tbody id="mt"></tbody>
      </table>
    </section>

    <!-- TAB: ĐẶT PHÒNG -->
    <section id="board">
      <div class="bar">
        <button class="btn o" id="newb">＋ ĐẶT PHÒNG / NHẬN KHÁCH</button>
        <button class="btn r" onclick="openWalk()">🚶 KHÁCH ĐẾN THẲNG</button>
        <button class="btn w" id="prev" title="Ngày trước">◀</button>
        <input type="date" class="d" id="day">
        <button class="btn w" id="next" title="Ngày sau">▶</button>
        <button class="btn" id="tod">📅 Hôm nay</button>
        <span class="sp"></span>
        <span id="cnt"></span>
      </div>

      <div class="wrap">
        <div class="big">
          <div>NGÀY</div>
          <div id="dn"></div>
        </div>
        <div class="grid" id="grid"></div>
        <div class="side">
          <div class="box">
            <h3 id="wh"></h3>
            <div id="wl"></div>
          </div>
          <div class="box" id="exb" hidden>
            <h3 style="background:#64748b">❌ HỦY – KHÁCH KHÔNG ĐẾN</h3>
            <div id="ex"></div>
          </div>
        </div>
      </div>
    </section>

    <!-- TAB: LỊCH SỬ -->
    <section id="hist" hidden>
      <div class="bar">
        <button class="btn g" id="exp">⬇ Xuất Excel</button>
        <span id="hs"></span>
      </div>
      <div id="hadm" hidden class="bar">
        <select id="clean">
          <option value="">🧹 Dọn dẹp dữ liệu…</option>
          <option value="hist30">Xóa lịch sử cũ hơn 30 ngày</option>
          <option value="histall">Xóa TOÀN BỘ lịch sử</option>
          <option value="deep">☠ Dọn dẹp sâu (xóa mọi dữ liệu)</option>
        </select>
      </div>
      <table>
        <thead>
          <tr>
            <th>STT</th>
            <th>Phòng số</th>
            <th>Ngày tháng năm</th>
            <th>Tên khách</th>
            <th>Nhân viên đặt</th>
            <th>Nhân viên thao tác</th>
            <th>Số lượng khách</th>
          </tr>
        </thead>
        <tbody id="hb"></tbody>
      </table>
    </section>

    <!-- TAB: CÀI ĐẶT -->
    <section id="cfg" hidden>
      <div id="adm" hidden class="box" style="padding:14px 16px;line-height:2.2">
        <b>Cài đặt quản lý:</b> tự hủy nếu khách không đến sau
        <input id="hold" type="number" min="0.25" max="12" step="0.25" style="width:74px"> giờ · tối đa
        <input id="maxu" type="number" min="1" max="50" style="width:64px"> tài khoản cùng lúc
        <button class="btn" id="saveS">💾 Lưu</button>
        <br>
        <span id="onl" style="font-size:13px;color:#475569"></span>
      </div>
      <div id="cfgx"></div>
    </section>

    <!-- TAB: THÔNG BÁO -->
    <section id="ntf" hidden>
      <div id="nl"></div>
      <h3>Thông báo đã xử lý <button class="btn w" id="ncl">🧹 Dọn dẹp</button></h3>
      <div id="nh"></div>
    </section>
  </main>
</div>

<div id="ver" style="text-align:center;font-size:11.5px;color:#94a3b8;padding:12px">Phiên bản 14</div>
<div id="modal" hidden><div id="mb"></div></div>

<script>
const $=s=>document.querySelector(s),ACT=['Đã đặt','Đang hoạt động'],esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
let LA=+sessionStorage.la||Date.now(),LW=0;const IDLE=20*60000;let S=null,day=null,T=sessionStorage.tk||'';if(Date.now()-LA>IDLE)T='';localStorage.removeItem('tk');
['pointerdown','keydown','touchstart','scroll','mousemove'].forEach(e=>addEventListener(e,()=>{LA=Date.now();if(LA-LW>3000){LW=LA;sessionStorage.la=LA}},{passive:true,capture:true}));const fmt=d=>d.split('-').reverse().join('/'),mn=t=>{const[h,m]=t.split(':').map(Number);return h*60+m};
const order=rs=>[...rs].sort((a,b)=>a.max-b.max||a.n-b.n);
const lvl=(r,g)=>r.off?'off':g>r.max?'over':g>=r.min?'ok':r.huge?'manager':'warn';
function toast(t){const e=$('#toast');e.textContent=t;e.hidden=false;clearTimeout(toast.h);toast.h=setTimeout(()=>e.hidden=true,3500)}
function beep(){try{const c=new(window.AudioContext||window.webkitAudioContext)(),o=c.createOscillator();o.frequency.value=880;o.connect(c.destination);o.start();setTimeout(()=>{o.stop();c.close()},500)}catch(e){}}
async function api(url,opt={}){opt.headers={'Content-Type':'application/json',Authorization:'Bearer '+T,'X-Idle':Math.round((Date.now()-LA)/1000)};const r=await fetch(url,opt);if(r.status===401){const j=await r.clone().json().catch(()=>({}));showLogin(j.error);throw new Error('auth')}return r}
function showLogin(msg){T='';sessionStorage.tk='';S=null;$('#app').hidden=true;$('#login').hidden=false;$('#le').textContent=msg&&msg!=='Cần đăng nhập'?msg:'';$('#ln').value=localStorage.nm||''}
$('#lf').onsubmit=async e=>{e.preventDefault();$('#le').textContent='';const r=await(await fetch('/api/login',{method:'POST',body:JSON.stringify({name:$('#ln').value,password:$('#lp').value})})).json();
 if(r.error){$('#le').textContent=r.error;return}T=r.token;sessionStorage.tk=T;LA=Date.now();sessionStorage.la=LA;localStorage.nm=r.user.name;$('#lp').value='';day=null;load()};
$('#out').onclick=async()=>{try{await api('/api/logout',{method:'POST'})}catch(e){}showLogin()};
async function load(){if(!T)return showLogin();try{S=await(await api('/api/state')).json();$('#login').hidden=true;$('#app').hidden=false;if(!day)day=S.today;gotNotes();render();renderManage();renderAlerts();renderMisc()}catch(e){}}
function gotNotes(){const mx=Math.max(0,...(S.notes||[]).map(n=>n.id));let ln=localStorage.ln===undefined?-1:+localStorage.ln;if(ln<0){localStorage.ln=mx;return}
 const nw=(S.notes||[]).filter(n=>n.id>ln);if(!nw.length)return;localStorage.ln=mx;beep();nw.forEach(n=>{const d=document.createElement('div');d.innerHTML=`<span>${esc(n.text)}</span><b>✕</b>`;d.querySelector('b').onclick=()=>d.remove();$('#notes').append(d);setTimeout(()=>d.remove(),5000)})}
async function post(a){return(await api('/api/act',{method:'POST',body:JSON.stringify(a)})).json()}
async function act(a){let r=await post(a);if(r.warn){if(!confirm(r.warn))return r;a.force=true;r=await post(a)}
 if(r.error){alert(r.error);return r}if(a.type==='add'&&a.room==='auto'&&r.room)toast('✅ Đã xếp vào '+r.room);await load();
 if(r.suggest&&confirm(`${r.suggest.room} vừa trống.\nXếp khách chờ "${r.suggest.name}" (${r.suggest.guests} khách, ${r.suggest.time}) vào ${r.suggest.room}?`))await act({type:'assign',id:r.suggest.id,room:r.suggest.room});return r}
const isAdmin=()=>S.me.role==='admin';
const freeOn=(date,rn,ex)=>!(S.rooms.find(r=>r.name===rn)||{}).off&&!S.bookings.some(b=>b.id!==ex&&!b.stack&&b.room===rn&&b.date===date&&ACT.includes(b.status));
const lateInfo=b=>{if(b.status!=='Đã đặt'||b.date!==S.today)return null;const l=mn(S.now)-mn(b.time);return l>=0?Math.max(0,Math.round(S.settings.hold*60-l+(b.extra||0))):null};
// Hiển thị thông tin nhân viên trên ô đặt phòng: ghi rõ cả NV booking và NV thao tác (nếu khác nhau hoặc hiển thị đầy đủ)
const staffCardText=b=>{const op=b.operatorName||b.ownerName;return op&&op!==b.ownerName?`👤 NV đặt: ${b.ownerName}\n✍️ NV thao tác: ${op}`:`👤 NV đặt: ${b.ownerName} (✍️ ${op})`};
function render(){const busy=document.activeElement&&['SELECT','INPUT'].includes(document.activeElement.tagName)&&document.activeElement.closest('#wl,#hist');
 $('#who').innerHTML=`👤 ${esc(S.me.name)}<small>${isAdmin()?'Admin':'Nhân viên'}</small>`;$('#day').value=day;$('#dn').textContent=+day.slice(8);let t=0,d=0,c=0;
 const sc={};document.querySelectorAll('#grid .card').forEach(c=>sc[c.dataset.r]=c.querySelector('.sl').scrollLeft);
 $('#grid').innerHTML=S.rooms.map(r=>{const b=S.bookings.find(x=>x.room===r.name&&!x.stack&&x.date===day&&ACT.includes(x.status));const k=!b?(r.off?'OFF':'TRONG'):b.status==='Đang hoạt động'?'CO':'DAT';k=='TRONG'?t++:k=='DAT'?d++:k=='CO'?c++:0;
  const li=b&&lateInfo(b),lab=li!==null&&b?`⏰ ĐẾN GIỜ! Khách đã đến chưa? (còn ${li} ph)`:{TRONG:'TRỐNG',DAT:'ĐÃ ĐẶT',CO:'CÓ KHÁCH',OFF:'🔧 SỬA CHỮA'}[k];
  const body=b?[`${nmc(b)} · ${b.guests?b.guests+' khách':'chưa rõ số khách'}`,`🕒 ${b.time}`,b.phone&&`📞 ${b.phone}`,staffCardText(b),b.note&&`📝 ${b.note}`].filter(Boolean).map(esc).join('\n'):`${r.off?'Tạm đóng (sửa chữa)\n':'Trống\n'}(${r.min}–${r.max} khách${r.pref?', ưu tiên '+r.pref+'–'+r.max:''})`;
  const ch=b&&S.bookings.find(x=>x.stack===b.id&&ACT.includes(x.status)),sl=[`<div class="slide" data-id="${b?b.id:''}"><div class="s">${ch?'Ca 2 · ':''}${lab}</div><div class="b">${body}</div></div>`];
  if(ch){const ov=ch.status==='Đang hoạt động'&&day===S.today&&mn(S.now)>=mn(ch.out);sl.unshift(`<div class="slide ST${ov?' late':''}" data-id="${ch.id}"><div class="s">Ca 1 · ${ov?'🚨 ĐẾN GIỜ CHECK-OUT':ch.status==='Đang hoạt động'?'GHÉP · CÓ KHÁCH':'GHÉP · ĐÃ ĐẶT'}</div><div class="b">${[`${nmc(ch)} · ${ch.guests} khách`,`🕒 ${ch.time} → ${ch.out}`,ch.phone&&`📞 ${ch.phone}`,staffCardText(ch),ch.note&&`📝 ${ch.note}`].filter(Boolean).map(esc).join('\n')}</div></div>`)}
  return`<div class="card ${k}${li!==null&&b?' late':''}" data-r="${r.name}"><div class="h"><span>${r.name}${r.lock?' 🔒':''}</span>${ch?'<span class="nvb">◀ Ca 1 | Ca 2 ▶</span>':''}</div><div class="sl">${sl.join('')}</div></div>`}).join('');
 document.querySelectorAll('#grid .card').forEach(c=>{if(sc[c.dataset.r])c.querySelector('.sl').scrollLeft=sc[c.dataset.r]});
 $('#cnt').innerHTML=`<span class="chip"><i class="dot g"></i>Trống ${t}</span> <span class="chip"><i class="dot o"></i>Đã đặt ${d}</span> <span class="chip"><i class="dot r"></i>Có khách ${c}</span>`;
 if(!busy){const W=S.bookings.filter(b=>b.status==='Hàng chờ'&&b.date===day).sort((a,b)=>a.id-b.id);$('#wh').textContent=`⏳ KHÁCH CHỜ ${fmt(day)} (${W.length}) – đến trước xếp trước`;
  $('#wl').innerHTML=`<div class="i"><button class="btn o" style="width:100%" onclick="openBook('',1)">＋ Thêm khách chờ</button></div>`+(W.map((b,i)=>{const fr=order(S.rooms).filter(r=>freeOn(day,r.name,b.id));const op=b.operatorName||b.ownerName;return`<div class="i"><span style="float:right;font-size:11px;color:#64748b">🕓 tạo ${b.cHM||'--'}</span><b>${i+1}. ${esc(nmc(b))}</b> · ${b.guests} khách · ${b.timed?'🕒'+b.time:'<i>không hẹn giờ (chờ tối đa 1 giờ)</i>'}<br>👤 Đặt: <b>${esc(b.ownerName)}</b>${op!==b.ownerName?` · ✍️ Nhập: <b>${esc(op)}</b>`:''} ${b.phone?'· 📞'+esc(b.phone):''} ${b.note?'<br>📝 '+esc(b.note):''}<br>
   ${fr.length?`<select id="as${b.id}"><option value="auto">🎲 Ngẫu nhiên (nhỏ trước)</option>${fr.map(r=>`<option value="${r.name}">${r.name}${lvl(r,b.guests)==='ok'?'':' ⚠'}</option>`).join('')}</select> <button class="btn g" onclick="assign(${b.id})">Xếp</button>`:'<i>Hết phòng trống</i>'}
   <button class="btn r" onclick="cancelW(${b.id})">Hủy</button></div>`}).join('')||'<div class="i" style="color:#64748b;text-align:center">Không có khách chờ</div>');
  const X=S.bookings.filter(b=>b.status==='Quá hạn'&&b.date===day);$('#exb').hidden=!X.length;$('#ex').innerHTML=X.map(b=>`<div class="i">${esc(nmc(b))} · ${b.room} · ${b.time} · NV đặt: ${esc(b.ownerName)}${b.operatorName&&b.operatorName!==b.ownerName?' (NV nhập: '+esc(b.operatorName)+')':''}</div>`).join('')}
 if(!busy){$('#hb').innerHTML=[...S.history].reverse().map(h=>`<tr class="${h.walkin?'t-ex':''}"><td>${h.walkin?'—':h.n}</td><td><b>${h.room.replace('PHÒNG ','')}</b></td><td>${fmt(h.date)}</td><td class="l">${esc(h.name||'')}${h.walkin?' <i>🚶 đến thẳng – không tính KPI</i>':''}</td><td>${esc(h.staff)}</td><td>${esc(h.operator||h.staff)}</td><td>${h.guests||'—'}</td></tr>`).join('')||'<tr><td colspan="7" style="color:#64748b;padding:24px">Chưa có lượt nào hoàn thành</td></tr>';
  const K=S.history.filter(h=>!h.walkin),by={};K.forEach(h=>by[h.staff]=(by[h.staff]||0)+1);$('#hs').innerHTML=`<span class="chip">Tổng (tính KPI): <b>${K.length}</b> lượt</span> <span class="chip">Đến thẳng: <b>${S.history.length-K.length}</b></span> `+Object.entries(by).map(([k,v])=>`<span class="chip">${esc(k)}: <b>${v}</b></span>`).join(' ');}}
window.assign=(id,p)=>act({type:'assign',id,room:$('#'+(p||'as')+id).value});
window.cancelW=id=>confirm('Hủy khách chờ này?')&&act({type:'status',id,status:'Hủy'});
// ---- cửa sổ
const M=$('#modal'),MB=$('#mb'),closeM=()=>{M.hidden=true};window.closeM=closeM;M.onclick=e=>{if(e.target===M)closeM()};
const fields=b=>`<div class="op-tag">✍️ Nhân viên thao tác (tài khoản đăng nhập): <b>${esc(b?.operatorName||S.me.name)}</b></div><label>Tên khách (không bắt buộc)</label><input id="m_n" value="${esc(b?.name)}"><label>Nhân viên booking <small>(người nhận đặt – có thể khác NV thao tác)</small></label><input id="m_s" placeholder="${esc(S.me.name)}" value="${esc(b?.ownerName)}"><label>Số lượng khách *</label><input id="m_g" type="number" min="1" max="50" value="${b?.guests||''}"><label>Giờ đặt <small>(khách chờ: bỏ trống nếu không hẹn giờ)</small></label><input id="m_t" type="time" value="${b&&(b.status!=='Hàng chờ'||b.timed)?b.time:''}"><label>SĐT (nếu có)</label><input id="m_p" value="${esc(b?.phone)}"><label>Ghi chú</label><textarea id="m_o" rows="2">${esc(b?.note)}</textarea>`;
const val=()=>({name:$('#m_n').value,staff:$('#m_s').value,guests:$('#m_g').value,time:$('#m_t').value,phone:$('#m_p').value,note:$('#m_o').value});
const go=async a=>{const r=await act(a);if(r&&r.ok)closeM()};
window.openBook=(pre,waitOnly)=>{
 MB.innerHTML=`<h2>${waitOnly?'⏳ Thêm khách chờ':'＋ Đặt phòng / nhận khách'}</h2><label>Ngày</label><input id="m_d" type="date" value="${day}" min="${S.today}"><div class="hint" id="th"></div>${fields(null)}
 ${waitOnly?'':'<label>Chọn phòng</label><select id="m_r"></select><div class="hint" id="rh"></div>'}
 <div class="row">${waitOnly?'':'<button class="btn r" id="now">⚡ Xếp ngay</button><button class="btn o" id="bk">Đặt phòng</button>'}<button class="btn ${waitOnly?'o':'w'}" id="wt">⏳ Vào hàng chờ</button><button class="btn w" onclick="closeM()">Đóng</button></div>`;
 const fill=()=>{if(waitOnly)return;const d=$('#m_d').value||day,g=+$('#m_g').value||0,cur=$('#m_r').value||pre||'auto',fr=order(S.rooms).filter(r=>freeOn(d,r.name));
  $('#m_r').innerHTML=`<option value="auto">🎲 Ngẫu nhiên – xếp phòng nhỏ trước</option>`+fr.map(r=>`<option value="${r.name}">${r.name} (${r.min}–${r.max} khách)${g&&lvl(r,g)!=='ok'?' ⚠':''}</option>`).join('');
  $('#m_r').value=[...$('#m_r').options].some(o=>o.value===cur)?cur:'auto';const f=g&&fr.find(r=>lvl(r,g)==='ok');
  $('#rh').textContent=g?(f?`Ngẫu nhiên sẽ chọn: ${f.name}`:'Không có phòng trống phù hợp – có thể cho vào hàng chờ'):'Điền số khách để xem gợi ý phòng';
  $('#now').hidden=d!==S.today;$('#bk').hidden=d<S.today;$('#th').textContent=d===S.today?`Hôm nay (bây giờ ${S.now}): bấm "Xếp ngay" nếu khách vào phòng liền (không cần chọn giờ), hoặc chọn giờ LỚN HƠN ${S.now} rồi bấm "Đặt phòng".`:''};
 ['m_d','m_g'].forEach(i=>$('#'+i).oninput=fill);fill();const base=()=>({...val(),date:$('#m_d').value||day,room:$('#m_r')?$('#m_r').value:''});
 if($('#bk')){$('#bk').onclick=()=>{const b=base();if(b.date===S.today&&(!b.time||b.time<=S.now))return alert('Đặt trong hôm nay: GIỜ ĐẶT phải lớn hơn giờ hiện tại ('+S.now+').\nKhách vào phòng liền: bấm "Xếp ngay".');go({type:'add',mode:'book',...b})};$('#now').onclick=()=>go({type:'add',mode:'now',...base()})}
 $('#wt').onclick=()=>go({type:'add',mode:'wait',...base()});M.hidden=false};
$('#newb').onclick=()=>openBook('');
$('#grid').onclick=e=>{const c=e.target.closest('.card');if(!c)return;const sl=c.querySelector('.sl');if(e.target.closest('.nvb')){sl.scrollBy({left:sl.scrollLeft<sl.clientWidth/2?sl.clientWidth:-sl.clientWidth,behavior:'smooth'});return}const s=e.target.closest('.slide'),id=s&&+s.dataset.id,b=id&&S.bookings.find(x=>x.id===id);if(b)openBooking(b);else openRoom(c.dataset.r)};
function openRoom(rn){const b=S.bookings.find(x=>x.room===rn&&!x.stack&&x.date===day&&ACT.includes(x.status));if(!b)return day<S.today?toast('Ngày đã qua'):(S.rooms.find(r=>r.name===rn)||{}).off?toast('Phòng đang sửa chữa'):openBook(rn);openBooking(b)}
window.doIn=id=>act({type:'status',id,status:'Đang hoạt động'});
window.doDone=id=>confirm('Xác nhận khách đã ra về? Phòng sẽ về TRỐNG và tính 1 lượt vào Lịch sử.')&&act({type:'status',id,status:'Hoàn thành'});
window.doCx=id=>confirm('Hủy lượt đặt này? (không tính vào lịch sử)')&&act({type:'status',id,status:'Hủy'});
window.doEdit=id=>openBooking(S.bookings.find(b=>b.id===id));
function openBooking(b){const wait=b.status==='Hàng chờ',li=lateInfo(b),fr=order(S.rooms).filter(x=>freeOn(b.date,x.name,b.id)),st=wait?'Hàng chờ':b.status==='Đang hoạt động'?'Có khách':'Đã đặt';
 MB.innerHTML=`<h2>${wait?'Khách chờ':b.room+(b.stack?' (ghép)':'')} · ${st} · ${fmt(b.date)}</h2>${li!==null?`<div class="late-box">⏰ <b>Đã đến giờ hẹn (${b.time}).</b> Khách đã đến chưa?<br>Còn <b>${li} phút</b> – quá hạn sẽ tự hủy phòng.<div class="row"><button class="btn g" id="arr">✅ Khách đã đến</button><button class="btn o" id="ext">⏱ Chờ thêm +30p</button><button class="btn r" id="noshow">❌ Khách không đến (hủy)</button></div></div>`:''}${fields(b)}
  ${b.stack?`<label>Giờ check-out *</label><input id="m_ou" type="time" value="${b.out||''}"><div class="hint">Phải check-out trước khách đặt phòng 1 giờ.</div>`:''}
  ${wait||b.stack?'':`<label>Đổi sang phòng khác</label><select id="m_r"><option>${b.room}</option>${fr.map(x=>`<option>${x.name}</option>`).join('')}</select>`}
  <div class="row"><button class="btn" id="sv">💾 Lưu</button>${!wait&&!b.stack&&b.status==='Đã đặt'&&b.date>=S.today&&mn(b.time)>=60?'<button class="btn o" id="stk">➕ Xếp chồng/Ghép</button>':''}${wait?'':b.status==='Đã đặt'?'<button class="btn r" id="in">Có khách</button>':'<button class="btn g" id="dn2">🏁 Hoàn thành</button>'}<button class="btn w" id="cx">✖ Hủy</button><button class="btn w" onclick="closeM()">Đóng</button></div>`;
 $('#sv').onclick=()=>go({type:'edit',id:b.id,room:$('#m_r')?$('#m_r').value:'',out:$('#m_ou')?$('#m_ou').value:'',...val()});
 if($('#stk'))$('#stk').onclick=()=>openStack(b);if($('#ext'))$('#ext').onclick=()=>go({type:'extend',id:b.id});
 [$('#in'),$('#arr')].forEach(x=>x&&(x.onclick=()=>go({type:'status',id:b.id,status:'Đang hoạt động'})));
 if($('#dn2'))$('#dn2').onclick=()=>doDone(b.id)&&closeM();
 [$('#cx'),$('#noshow')].forEach(x=>x&&(x.onclick=()=>doCx(b.id)&&closeM()));M.hidden=false}
// ---- tab QUẢN LÝ
const SORT={'Đang hoạt động':0,'Đã đặt':1,'Hàng chờ':2,'Quá hạn':3},TC={'Đang hoạt động':'t-co','Đã đặt':'t-dat','Hàng chờ':'t-wait','Quá hạn':'t-ex'};
function renderManage(force){if(!S)return;const g=document.activeElement;if(!force&&g&&['SELECT','INPUT'].includes(g.tagName)&&g.closest('#mng'))return;
 if(!$('#mday').value)$('#mday').value=S.today;$('#adm').hidden=!isAdmin();$('#hadm').hidden=!isAdmin();
 if(isAdmin()&&!(document.activeElement&&document.activeElement.closest('#cfg'))){$('#hold').value=S.settings.hold;$('#maxu').value=S.settings.maxUsers;$('#onl').innerHTML=`Đang đăng nhập (${S.online.length}/${S.settings.maxUsers}): `+S.online.map(o=>esc(o.name)+' ('+(o.role==='admin'?'Admin':'Nhân viên')+')').join(', ')}
 const md=$('#mday').value,all=$('#mall').checked,L=S.bookings.filter(b=>all||b.date===md).sort((a,b)=>a.date.localeCompare(b.date)||SORT[a.status]-SORT[b.status]||a.time.localeCompare(b.time));
 $('#mt').innerHTML=L.map(b=>{const li=lateInfo(b),fr=order(S.rooms).filter(r=>freeOn(b.date,r.name,b.id));let act='';
  if(b.status==='Hàng chờ')act=(fr.length?`<select id="ms${b.id}"><option value="auto">Ngẫu nhiên</option>${fr.map(r=>`<option value="${r.name}">${r.name}${lvl(r,b.guests)==='ok'?'':' ⚠'}</option>`).join('')}</select> <button class="btn g" onclick="assign(${b.id},'ms')">Xếp</button>`:'<i>Hết phòng</i>')+` <button class="btn w" onclick="doEdit(${b.id})">Sửa</button><button class="btn r" onclick="doCx(${b.id})">Hủy</button>`;
  else if(b.status==='Đã đặt')act=`<button class="btn r" onclick="doIn(${b.id})">Có khách</button><button class="btn w" onclick="doEdit(${b.id})">Sửa</button><button class="btn w" onclick="doCx(${b.id})">Hủy</button>`;
  else if(b.status==='Đang hoạt động')act=`<button class="btn g" onclick="doDone(${b.id})">Hoàn thành</button><button class="btn w" onclick="doEdit(${b.id})">Sửa</button><button class="btn w" onclick="doCx(${b.id})">Hủy</button>`;
  return`<tr class="${TC[b.status]}"><td>${fmt(b.date)}</td><td>${b.time}${b.stack?' → '+b.out:''}</td><td class="l"><b>${esc(nmc(b))}</b>${b.phone?'<br><small style="color:#475569">'+esc(b.phone)+'</small>':''}</td><td>${b.guests||'—'}</td><td><b>${b.room||'—'}</b>${b.stack?'<br><small style="color:#7c3aed;font-weight:600">ghép</small>':''}</td><td>${esc(b.ownerName)}</td><td>${esc(b.operatorName||b.ownerName)}</td><td class="l">${esc(b.note)}</td><td><b>${li!==null?'⏰ ĐẾN GIỜ (còn '+li+' ph)':b.status==='Quá hạn'?'Hủy – khách không đến':b.status}</b></td><td class="l">${act}</td></tr>`}).join('')||'<tr><td colspan="10" style="color:#64748b;padding:24px">Không có lượt nào</td></tr>'}
$('#newm').onclick=()=>openBook('');$('#mday').onchange=()=>renderManage(true);$('#mall').onchange=()=>renderManage(true);
// ---- xếp chồng/ghép
window.openStack=A=>{const lim=mn(A.time)-60,h2=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0'),td=A.date===S.today;
 MB.innerHTML=`<h2>➕ Xếp chồng/Ghép – ${A.room}</h2><div class="late-box">Khách A: <b>${esc(A.name)}</b> đặt <b>${A.time}</b> ngày ${fmt(A.date)}.<br>Khách ghép phải <b>CHECK-OUT chậm nhất ${h2(lim)}</b> (trước khách A 1 giờ).</div><div class="op-tag">✍️ Nhân viên thao tác: <b>${esc(S.me.name)}</b></div><label>Tên khách (không bắt buộc)</label><input id="s_n"><label>Nhân viên booking <small>(bỏ trống = tên đăng nhập)</small></label><input id="s_s" placeholder="${esc(S.me.name)}"><label>Số lượng khách *</label><input id="s_g" type="number" min="1" max="50"><label>Giờ check-in${td?' (bỏ trống nếu bấm "Check-in ngay")':''}</label><input id="s_i" type="time"><label>Giờ check-out *</label><input id="s_o" type="time" value="${h2(Math.max(0,lim))}"><label>SĐT</label><input id="s_p"><label>Ghi chú</label><textarea id="s_t" rows="2"></textarea>
 <div class="row">${td?'<button class="btn r" id="s_now">⚡ Check-in ngay</button>':''}<button class="btn o" id="s_bk">Đặt trước</button><button class="btn w" onclick="closeM()">Đóng</button></div>`;
 const v=m=>({type:'stack',on:A.id,mode:m,name:$('#s_n').value,staff:$('#s_s').value,guests:$('#s_g').value,time:$('#s_i').value,out:$('#s_o').value,phone:$('#s_p').value,note:$('#s_t').value});
 $('#s_bk').onclick=()=>go(v('book'));if($('#s_now'))$('#s_now').onclick=()=>go(v('now'));M.hidden=false};
// ---- tab THÔNG BÁO
function renderAlerts(){const A=S.alerts||[],P=A.filter(a=>a.pri);$('#bdg').textContent=A.length;$('#bdg').hidden=!A.length;document.title=(A.length?'('+A.length+') ':'')+'Về Nguồn – Đặt phòng';
 $('#pri').innerHTML=P.map(a=>`<div><span>${esc(a.text)}</span><button class="btn g" onclick="doDone(${a.bid})">✅ Xác nhận đã trả phòng</button></div>`).join('');
 const btn=a=>a.kind==='arrive'?`<button class="btn g" onclick="doIn(${a.bid})">✅ Khách đã đến</button><button class="btn o" onclick="act({type:'extend',id:${a.bid}})">⏱ Chờ thêm +30p</button><button class="btn r" onclick="doCx(${a.bid})">❌ Không đến (hủy)</button>`:a.kind==='out'?`<button class="btn g" onclick="doDone(${a.bid})">✅ Xác nhận đã trả phòng</button>`:(a.kind==='room'?`<button class="btn g" onclick="act({type:'assign',id:${a.bid},room:'${a.room}'})">Xếp vào ${a.room}</button>`:'')+(a.due?`<button class="btn o" onclick="act({type:'wext',id:${a.bid}})">${a.timed?'+1 giờ':'Tiếp tục chờ +1 giờ'}</button>`:'')+`<button class="btn r" onclick="doCx(${a.bid})">Hủy</button>`;
 $('#nl').innerHTML=A.map(a=>`<div class="al${a.pri?' pri':''}"><div>${esc(a.text)}</div><div class="row2">${btn(a)}</div></div>`).join('')||'<div class="box"><div class="i" style="color:#166534;font-weight:600">✔ Không có thông báo cần xử lý</div></div>';
 $('#nh').innerHTML=[...(S.notes||[])].reverse().map(n=>`<div class="box"><div class="i">${new Date(n.t).toLocaleString('vi-VN')} – ${esc(n.text)}</div></div>`).join('')||'<div class="box"><div class="i" style="color:#64748b">Chưa có</div></div>';
 const seen=renderAlerts.s||(renderAlerts.s=new Set(JSON.parse(sessionStorage.as||'[]'))),nw=A.filter(a=>!seen.has(a.key));
 if(nw.length){beep();nw.forEach(a=>{seen.add(a.key);const d=document.createElement('div');d.innerHTML=`<span>${esc(a.text)}</span><b>✕</b>`;d.querySelector('b').onclick=()=>d.remove();$('#notes').append(d);setTimeout(()=>d.remove(),5000)});sessionStorage.as=JSON.stringify([...seen].slice(-200))}
 if(P.length&&Date.now()-(renderAlerts.b||0)>30000){renderAlerts.b=Date.now();beep()}}
const nmc=b=>b.name||(b.walkin?'Khách đến thẳng':'(không tên)');
$('#ncl').onclick=()=>confirm('Xóa các thông báo đã xử lý?')&&act({type:'clearnotes'});
// ---- khách đến thẳng
window.openWalk=()=>{const fr=order(S.rooms).filter(r=>freeOn(S.today,r.name));
 MB.innerHTML=`<h2>🚶 Khách đến thẳng</h2><div class="hint">Không cần tên/SĐT. Vào phòng ngay và KHÔNG tính vào lịch sử Excel (KPI).</div><div class="op-tag">✍️ Nhân viên thao tác: <b>${esc(S.me.name)}</b></div><label>Chọn phòng</label><select id="w_r">${fr.map(r=>`<option value="${r.name}">${r.name} (${r.min}–${r.max} khách)</option>`).join('')}<option value="auto">🎲 Tự chọn (cần nhập số khách)</option></select><label>Số lượng khách (không bắt buộc)</label><input id="w_g" type="number" min="1" max="50"><label>Ghi chú (không bắt buộc)</label><textarea id="w_o" rows="2"></textarea><div class="row"><button class="btn r" id="w_go">⚡ Vào phòng ngay</button><button class="btn w" onclick="closeM()">Đóng</button></div>`;
 $('#w_go').onclick=()=>go({type:'add',mode:'walkin',room:$('#w_r').value,guests:$('#w_g').value,note:$('#w_o').value});M.hidden=false};
// ---- giao diện + khóa + bảo trì
const TH={dk:'#0f766e',blue:'#0284c7',hd:'#f1f5f9',g:'#10b981',o:'#f59e0b',r:'#ef4444'},THL={dk:'Màu chủ đạo (thanh menu, tiêu đề)',blue:'Màu tiêu đề bảng',hd:'Màu nền tên phòng',g:'Màu PHÒNG TRỐNG',o:'Màu ĐÃ ĐẶT',r:'Màu CÓ KHÁCH'};
function applyTheme(t){t=t||{};const R=document.documentElement.style;for(const k in TH)R.setProperty('--'+k,/^#[0-9a-f]{6}$/i.test(t[k]||'')?t[k]:TH[k]);R.setProperty('--ch',(t.ch||184)+'px');R.setProperty('--cw',(t.cw||195)+'px');
 const h=$('.brand h1'),ti=t.title||'QUÁN ĂN GIA ĐÌNH VỀ NGUỒN';if(h.textContent!==ti)h.textContent=ti;const src='/logo.png'+(t.logoV?'?v='+t.logoV:'');document.querySelectorAll('.brand img,#login img').forEach(i=>{if(i.getAttribute('src')!==src&&!window.LOGO)i.setAttribute('src',src)})}
function renderMisc(){const a=isAdmin();$('#tabcfg').hidden=!a;const lk=!a&&S.settings.lock==='admin',mt=a&&S.settings.maint;$('#lockbar').hidden=!(lk||mt);$('#lockbar').textContent=lk?'🔒 Admin đang KHÓA thao tác – bạn chỉ xem được.':'🛠 Web đang BẢO TRÌ – nhân viên không đăng nhập được.';if(!window.themePrev)applyTheme(S.settings.theme)}
function renderCfg(){if(!S||!isAdmin())return;const s=S.settings,t=s.theme||{};window.themePrev=false;window.LOGO=undefined;
 $('#cfgx').innerHTML=`<div class="box"><h3>🔒 Khóa thao tác · 🛠 Bảo trì · 🚪 Đăng xuất</h3><div class="i" style="line-height:2.4">Quyền thao tác trên phòng (đặt, sửa, nhận khách, hủy…): <select id="c_lock" style="width:auto;display:inline-block"><option value="all">Mọi người</option><option value="admin">Chỉ Admin</option></select><br><label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" id="c_mt"> 🛠 Tạm đóng web để bảo trì (chỉ Admin vào được)</label> <input id="c_mm" placeholder="Lời nhắn cho nhân viên" style="width:260px"><br><button class="btn" id="c_s1">💾 Lưu</button> <button class="btn r" id="c_kick">🚪 Buộc đăng xuất tất cả nhân viên</button></div></div>
 <div class="box"><h3>🏠 Phòng: số khách · tắt/bật · khóa</h3><div class="i" style="overflow-x:auto"><table><thead><tr><th>Phòng</th><th>Tối thiểu</th><th>Tối đa</th><th>Tắt (sửa chữa)</th><th>🔒 Chỉ Admin</th></tr></thead><tbody>${S.rooms.map((r,i)=>`<tr><td><b>${r.name}</b></td><td><input type="number" min="1" max="60" id="c_mi${i}" value="${r.min}"></td><td><input type="number" min="1" max="60" id="c_ma${i}" value="${r.max}"></td><td><input type="checkbox" id="c_of${i}" ${r.off?'checked':''}></td><td><input type="checkbox" id="c_lk${i}" ${r.lock?'checked':''}></td></tr>`).join('')}</tbody></table><button class="btn" id="c_s2">💾 Lưu phòng</button></div></div>
 <div class="box"><h3>🎨 Giao diện</h3><div class="i" style="line-height:2.5">Tên hiển thị: <input id="t_ti" value="${esc(t.title||'')}" placeholder="QUÁN ĂN GIA ĐÌNH VỀ NGUỒN" style="width:280px"><br>Logo: <input type="file" id="t_lg" accept="image/*" style="padding:5px"><br>${Object.keys(TH).map(k=>`<label style="display:inline-flex;align-items:center;gap:8px;margin-right:16px">${THL[k]} <input type="color" id="t_c_${k}" value="${t[k]||TH[k]}"></label>`).join('<br>')}<br>Chiều cao ô phòng: <input type="range" id="t_ch" min="110" max="320" value="${t.ch||184}" style="vertical-align:middle"> <span id="t_chv">${t.ch||184}px</span><br>Chiều rộng ô phòng: <input type="range" id="t_cw" min="110" max="300" value="${t.cw||195}" style="vertical-align:middle"> <span id="t_cwv">${t.cw||195}px</span><br><button class="btn" id="t_sv">💾 Lưu giao diện</button> <button class="btn w" id="t_rs">↺ Mặc định (cả logo)</button></div></div>`;
 $('#c_lock').value=s.lock||'all';$('#c_mt').checked=!!s.maint;$('#c_mm').value=s.maintMsg||'';
 $('#c_s1').onclick=async()=>{const r=await act({type:'settings',lock:$('#c_lock').value,maint:$('#c_mt').checked,maintMsg:$('#c_mm').value});if(r&&r.ok)toast('Đã lưu')};
 $('#c_kick').onclick=async()=>{if(confirm('Buộc đăng xuất TẤT CẢ nhân viên?')){const r=await act({type:'settings',kick:1});if(r&&r.ok)toast('Đã đăng xuất mọi nhân viên')}};
 $('#c_s2').onclick=async()=>{const rooms={};S.rooms.forEach((r,i)=>rooms[r.name]={min:$('#c_mi'+i).value,max:$('#c_ma'+i).value,off:$('#c_of'+i).checked,lock:$('#c_lk'+i).checked});const r=await act({type:'settings',rooms});if(r&&r.ok){toast('Đã lưu phòng');renderCfg()}};
 const th=()=>{const o={title:$('#t_ti').value,ch:$('#t_ch').value,cw:$('#t_cw').value};Object.keys(TH).forEach(k=>o[k]=$('#t_c_'+k).value);return o},pv=()=>{window.themePrev=true;$('#t_chv').textContent=$('#t_ch').value+'px';$('#t_cwv').textContent=$('#t_cw').value+'px';applyTheme({...th(),logoV:t.logoV})};
 ['t_ti','t_ch','t_cw',...Object.keys(TH).map(k=>'t_c_'+k)].forEach(i=>$('#'+i).oninput=pv);
 $('#t_lg').onchange=e=>{const f=e.target.files[0];if(!f)return;const im=new Image();im.onload=()=>{const k=Math.min(1,220/Math.max(im.width,im.height)),c=document.createElement('canvas');c.width=Math.round(im.width*k);c.height=Math.round(im.height*k);c.getContext('2d').drawImage(im,0,0,c.width,c.height);let u=c.toDataURL('image/png');if(u.length>140000)u=c.toDataURL('image/jpeg',.85);if(u.length>145000)return alert('Logo quá lớn, hãy chọn ảnh nhỏ hơn.');window.LOGO=u;window.themePrev=true;document.querySelectorAll('.brand img').forEach(i=>i.src=u)};im.src=URL.createObjectURL(f)};
 $('#t_sv').onclick=async()=>{const a={type:'settings',theme:th()};if(window.LOGO)a.logo=window.LOGO;const r=await act(a);if(r&&r.ok){window.themePrev=false;window.LOGO=undefined;toast('Đã lưu giao diện')}};
 $('#t_rs').onclick=async()=>{if(!confirm('Khôi phục giao diện mặc định (cả logo)?'))return;const r=await act({type:'settings',theme:{},logo:'reset'});if(r&&r.ok){window.themePrev=false;window.LOGO=undefined;renderCfg()}}}
// ---- điều khiển
function shift(n){const d=new Date(day+'T12:00:00');d.setDate(d.getDate()+n);day=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;render()}
$('#prev').onclick=()=>shift(-1);$('#next').onclick=()=>shift(1);$('#tod').onclick=()=>{day=S.today;render()};$('#day').onchange=e=>{day=e.target.value||S.today;render()};
document.querySelectorAll('.tab[data-t]').forEach(b=>b.onclick=()=>{document.querySelectorAll('.tab[data-t]').forEach(x=>x.classList.toggle('on',x===b));['mng','board','hist','ntf','cfg'].forEach(s=>$('#'+s).hidden=s!==b.dataset.t);if(b.dataset.t==='mng')renderManage(true);if(b.dataset.t==='cfg')renderCfg()});
$('#exp').onclick=async()=>{const r=await api('/api/export');const u=URL.createObjectURL(await r.blob()),a=document.createElement('a');a.href=u;a.download='lich-su-dat-phong.xlsx';a.click();URL.revokeObjectURL(u)};
$('#saveS').onclick=async()=>{const r=await act({type:'settings',hold:$('#hold').value,maxUsers:$('#maxu').value});if(r.ok)toast('Đã lưu cài đặt')};
$('#clean').onchange=e=>{const v=e.target.value;e.target.value='';if(!v)return;const deep=v==='deep';
 if(confirm(deep?'DỌN DẸP SÂU: xóa TOÀN BỘ lượt đặt phòng, khách chờ và lịch sử. Không thể hoàn tác!':'Xóa lịch sử đã chọn? Không thể hoàn tác.')&&(!deep||prompt('Gõ XOA để xác nhận dọn dẹp sâu:')==='XOA'))act({type:'cleanup',scope:v})};
fetch('/version',{cache:'no-store'}).then(r=>r.json()).then(v=>{const e=$('#ver');if(v.server!==14||v.page!==14){e.style.color='#dc2626';e.style.fontWeight='bold';e.textContent=`⚠ Phiên bản không khớp: trang 14 · máy chủ ${v.server} · file giao diện ${v.page}. Hãy kiểm tra lại các file trên GitHub rồi Deploy lại trên Render.`}else e.textContent='Phiên bản 14 · đã cập nhật đầy đủ'}).catch(()=>{const e=$('#ver');e.style.color='#dc2626';e.style.fontWeight='bold';e.textContent='⚠ Máy chủ đang chạy BẢN CŨ: file server.js trên GitHub chưa được cập nhật hoặc Render chưa Deploy bản mới.'});
if('serviceWorker' in navigator){navigator.serviceWorker.register('/sw.js').catch(()=>{})}
load();setInterval(()=>{if(T&&Date.now()-LA>IDLE){closeM();showLogin('Đã tự đăng xuất do không sử dụng quá 20 phút. Vui lòng đăng nhập lại.');return}if(T&&M.hidden)load()},5000);
</script>
</body>
</html>`,
  '/manifest.json': `{"name":"Quán ăn gia đình Về Nguồn","short_name":"Về Nguồn","start_url":"/","display":"standalone","background_color":"#f8fafc","theme_color":"#0f766e","icons":[{"src":"/icon-192.png","sizes":"192x192","type":"image/png","purpose":"any maskable"},{"src":"/icon-512.png","sizes":"512x512","type":"image/png","purpose":"any maskable"}]}`,
  '/sw.js': `const CACHE_NAME='ve-nguon-pwa-v14';self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open(CACHE_NAME).then(c=>c.addAll(['/','/index.html','/manifest.json','/logo.png','/icon-192.png']).catch(()=>{})))});self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE_NAME).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(u.pathname.startsWith('/api/')||u.pathname==='/version'||e.request.method!=='GET')return;e.respondWith(fetch(e.request).then(r=>{if(r&&r.status===200){const cl=r.clone();caches.open(CACHE_NAME).then(c=>c.put(e.request,cl))}return r}).catch(()=>caches.match(e.request)))});`,
  '/logo.png': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><circle cx="40" cy="40" r="38" fill="#FEF3C7"/><circle cx="46" cy="28" r="10" fill="#F59E0B"/><path d="M8 56 Q 28 42, 48 54 T 76 50 L 76 76 L 8 76 Z" fill="#0F766E"/></svg>'),
  '/icon-192.png': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><circle cx="40" cy="40" r="38" fill="#FEF3C7"/><circle cx="46" cy="28" r="10" fill="#F59E0B"/><path d="M8 56 Q 28 42, 48 54 T 76 50 L 76 76 L 8 76 Z" fill="#0F766E"/></svg>'),
  '/icon-512.png': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><circle cx="40" cy="40" r="38" fill="#FEF3C7"/><circle cx="46" cy="28" r="10" fill="#F59E0B"/><path d="M8 56 Q 28 42, 48 54 T 76 50 L 76 76 L 8 76 Z" fill="#0F766E"/></svg>')
};
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg' };

// ---------- HTTP API ----------
const send = (res, code, data, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
};
const body = req => new Promise(ok => { let b = ''; req.on('data', c => b += c); req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch { ok({}); } }); });
const user = req => {
  const tk = (req.headers.authorization || '').replace(/^Bearer /, ''), u = SESS.get(tk);
  if (!u) return null;
  const idle = Number(req.headers['x-idle']) * 1000;
  if (Date.now() - u.last > IDLE_MS || (!isNaN(idle) && idle > IDLE_MS)) { SESS.delete(tk); return 'idle'; }
  u.last = Date.now();
  return u;
};
setInterval(() => { const now = Date.now(); for (const [k, u] of SESS) if (now - u.last > IDLE_MS) SESS.delete(k); }, 60000);
const txt = (v, m = 120) => String(v || '').trim().slice(0, m);

const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  try {
    if (req.method === 'POST' && url === '/api/login') {
      const b = await body(req), name = txt(b.name, 40), p = String(b.password || '');
      const role = p === PASS.admin ? 'admin' : p === PASS.staff ? 'staff' : null;
      if (!name) return send(res, 400, { error: 'Vui lòng nhập họ và tên.' });
      if (!role) return send(res, 401, { error: 'Sai mật khẩu.' });
      if (db.settings.maint && role !== 'admin') return send(res, 503, { error: db.settings.maintMsg || 'Web đang bảo trì, vui lòng quay lại sau.' });
      if (SESS.size >= (db.settings.maxUsers || 10)) return send(res, 429, { error: `Đã đạt tối đa ${db.settings.maxUsers} tài khoản đang đăng nhập.` });
      const token = crypto.randomBytes(18).toString('hex');
      SESS.set(token, { name, role, last: Date.now() });
      return send(res, 200, { token, user: { name, role } });
    }
    if (req.method === 'POST' && url === '/api/logout') {
      SESS.delete((req.headers.authorization || '').replace(/^Bearer /, ''));
      return send(res, 200, { ok: true });
    }
    if (url.startsWith('/api/')) {
      const u = user(req);
      if (u === 'idle') return send(res, 401, { error: 'Đã tự đăng xuất do không sử dụng quá 20 phút. Vui lòng đăng nhập lại.' });
      if (!u) return send(res, 401, { error: 'Cần đăng nhập' });
      if (db.settings.maint && u.role !== 'admin') {
        SESS.delete((req.headers.authorization || '').replace(/^Bearer /, ''));
        return send(res, 401, { error: db.settings.maintMsg || 'Web đang bảo trì.' });
      }
      tick();
      if (req.method === 'GET' && url === '/api/state') {
        return send(res, 200, {
          today: today(),
          now: nowHM(),
          rooms: rooms(),
          bookings: db.bookings,
          history: db.history,
          notes: db.notes,
          settings: db.settings,
          alerts: alerts(),
          me: u,
          online: [...SESS.values()].map(x => ({ name: x.name, role: x.role }))
        });
      }
      if (req.method === 'GET' && url === '/api/export') {
        const rows = [['STT', 'Phòng số', 'Ngày tháng năm', 'Tên khách', 'Nhân viên đặt', 'Nhân viên thao tác', 'Số lượng khách']];
        db.history.filter(h => !h.walkin).forEach(h => rows.push([
          h.n,
          h.room.replace('PHÒNG ', ''),
          h.date.split('-').reverse().join('/'),
          h.name || '',
          h.staff || '',
          h.operator || h.staff || '',
          h.guests || ''
        ]));
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="lich-su-dat-phong.xlsx"'
        });
        return res.end(makeXlsx(rows));
      }
      if (req.method === 'POST' && url === '/api/act') return send(res, 200, handle(await body(req), u));
    }

    // Kiểm tra phiên bản đang chạy trên máy chủ
    if (url === '/version') {
      let page = APP_VERSION;
      try {
        const fp = path.join(PUB, 'index.html');
        if (fs.existsSync(fp)) {
          const m = fs.readFileSync(fp, 'utf8').match(/app-version" content="(\d+)"/);
          if (m) page = +m[1];
        }
      } catch (e) {}
      return send(res, 200, { server: APP_VERSION, page: Math.max(APP_VERSION, page) });
    }

    const reqP = url === '/' ? '/index.html' : url;
    if (reqP === '/logo.png' && db.settings.logoData) {
      const m = db.settings.logoData.match(/^data:([^;]+);base64,(.+)$/);
      if (m) return send(res, 200, Buffer.from(m[2], 'base64'), m[1]);
    }
    const fp = path.join(PUB, path.normalize(reqP));
    if (fp.startsWith(PUB) && fs.existsSync(fp) && fs.statSync(fp).isFile()) {
      const raw = fs.readFileSync(fp);
      let useDisk = true;
      if (reqP === '/index.html') {
        const m = raw.toString('utf8').match(/app-version" content="(\d+)"/);
        if (!m || +m[1] < APP_VERSION) useDisk = false;
      }
      if (useDisk) return send(res, 200, raw, MIME[path.extname(fp)] || 'application/octet-stream');
    }
    if (EMBED[reqP]) {
      const ext = path.extname(reqP);
      const data = ext === '.png' && typeof EMBED[reqP] === 'string'
        ? Buffer.from(EMBED[reqP], 'base64')
        : EMBED[reqP];
      return send(res, 200, data, MIME[ext] || 'text/plain');
    }
    send(res, 404, 'Not found', 'text/plain');
  } catch (e) { console.error(e); send(res, 500, { error: 'Lỗi máy chủ' }); }
});

// ---------- Xử lý thao tác ----------
function handle(a, u) {
  const td = today(), hm = nowHM();
  const deny = r => u.role !== 'admin' && (db.settings.lock === 'admin' || (r && (rooms().find(x => x.name === r) || {}).lock));

  if (a.type === 'add') {
    if (deny(a.room !== 'auto' ? a.room : null)) return { error: 'Admin đang khóa thao tác này.' };
    const walk = a.mode === 'walkin', now = a.mode === 'now' || walk, wait = a.mode === 'wait';
    const name = txt(a.name, 60), guests = Number(a.guests) || 0, date = now ? td : txt(a.date, 10), phone = txt(a.phone, 20), nte = txt(a.note, 200);
    // staff = Nhân viên booking (người nhận đặt bàn); operatorName = Nhân viên thao tác (tài khoản đang đăng nhập)
    const staff = txt(a.staff, 40) || u.name;
    const operatorName = u.name;
    let time = now ? hm : txt(a.time, 5);
    const timed = !wait || !!time;
    if (!walk && (!Number.isInteger(guests) || guests < 1 || guests > 50)) return { error: 'Nhập số khách từ 1 đến 50.' };
    if (!validD(date) || date < td) return { error: 'Không thể đặt ngày trong quá khứ.' };
    if (timed && !validT(time)) return { error: 'Giờ đặt chưa hợp lệ.' };
    if (!now && !wait && date === td && time <= hm) return { error: `Đặt trong hôm nay: giờ đặt phải LỚN HƠN giờ hiện tại (${hm}). Nếu khách vào phòng liền hãy bấm "Xếp ngay".` };
    if (wait && !timed) time = hm;
    let room = '';
    if (!wait) {
      if (a.room === 'auto') {
        if (walk && !guests) return { error: 'Chọn tự chọn phòng thì cần nhập số lượng khách.' };
        const f = findRoom(date, guests || 3);
        if (!f) return { error: 'Không còn phòng trống phù hợp. Hãy cho khách vào HÀNG CHỜ.' };
        room = f.name;
      } else {
        const r = rooms().find(x => x.name === a.room);
        if (!r || r.off) return { error: 'Phòng không tồn tại hoặc đang sửa chữa.' };
        if (deny(r.name)) return { error: `${r.name} đã bị Admin khóa.` };
        if (!isFree(date, r.name)) return { error: `${r.name} đã có lượt đặt trong ngày ${date}.` };
        if (guests) {
          const lv = level(r, guests);
          if (lv === 'over' && !a.force) return { warn: `⚠ ${r.name} tối đa ${r.max} khách (khách đặt ${guests}). Vẫn chọn?` };
          if (lv === 'warn' && !a.force) return { warn: `⚠ ${r.name} dành cho ${r.min}–${r.max} khách (chỉ có ${guests} khách). Vẫn chọn?` };
          if (lv === 'manager' && !a.force) return { warn: `⚠ ${r.name} dành cho ${r.min}–${r.max} khách. Chỉ có ${guests} khách – cần sự đồng ý của quản lý. Vẫn chọn?` };
        }
        room = r.name;
      }
    }
    db.bookings.push({
      id: db.seq++,
      date,
      time,
      timed,
      name,
      guests,
      phone,
      note: nte,
      room,
      walkin: walk,
      status: wait ? 'Hàng chờ' : now ? 'Đang hoạt động' : 'Đã đặt',
      ownerName: staff,
      operatorName,
      cHM: hm
    });
    save();
    return { ok: true, room };
  }

  if (a.type === 'assign') {
    const b = db.bookings.find(x => x.id === a.id);
    if (!b || b.status !== 'Hàng chờ') return { error: 'Khách không còn trong hàng chờ.' };
    if (deny(a.room !== 'auto' ? a.room : null)) return { error: 'Admin đang khóa thao tác này.' };
    let r = a.room === 'auto' ? findRoom(b.date, b.guests, b.id) : rooms().find(x => x.name === a.room);
    if (!r) return { error: 'Không có phòng trống phù hợp.' };
    if (deny(r.name)) return { error: `${r.name} đã bị Admin khóa.` };
    if (!isFree(b.date, r.name, b.id)) return { error: `${r.name} đã có lượt đặt.` };
    const lv = level(r, b.guests);
    if (lv !== 'ok' && !a.force) return { warn: `⚠ ${r.name} (${r.min}–${r.max} khách) chưa tối ưu cho ${b.guests} khách. Vẫn xếp?` };
    b.room = r.name;
    b.status = 'Đã đặt';
    b.operatorName = u.name;
    if (!b.timed) { b.time = hm; b.timed = true; }
    save();
    return { ok: true };
  }

  if (a.type === 'stack') {
    const A = db.bookings.find(x => x.id === a.on);
    if (!A || A.stack || A.status !== 'Đã đặt' || A.date < td) return { error: 'Chỉ xếp chồng lên lượt ĐÃ ĐẶT từ hôm nay trở đi.' };
    if (deny(A.room)) return { error: 'Admin đang khóa thao tác này.' };
    if (db.bookings.some(x => x.stack === A.id && ACTIVE.includes(x.status))) return { error: 'Phòng này đã có lượt xếp chồng.' };
    const now = a.mode === 'now', time = now ? hm : txt(a.time, 5), out = txt(a.out, 5), guests = Number(a.guests) || 0;
    const staff = txt(a.staff, 40) || u.name;
    const operatorName = u.name;
    if (!Number.isInteger(guests) || guests < 1 || guests > 50) return { error: 'Nhập số khách 1–50.' };
    if (now && A.date !== td) return { error: 'Chỉ check-in ngay trong hôm nay.' };
    if (!validT(time) || !validT(out)) return { error: 'Giờ check-in và check-out chưa hợp lệ.' };
    if (!now && A.date === td && time <= hm) return { error: `Giờ check-in phải lớn hơn ${hm}, hoặc bấm "Check-in ngay".` };
    if (toMin(out) <= toMin(time)) return { error: 'Giờ check-out phải sau giờ check-in.' };
    if (toMin(A.time) - toMin(out) < 60) return { error: `Khách ghép phải check-out TRƯỚC khách đặt phòng (${A.time}) ít nhất 1 giờ.` };
    const r = rooms().find(x => x.name === A.room);
    if (r && level(r, guests) !== 'ok' && !a.force) return { warn: `⚠ ${r.name} (${r.min}–${r.max} khách) chưa tối ưu cho ${guests} khách. Vẫn xếp chồng?` };
    db.bookings.push({
      id: db.seq++,
      stack: A.id,
      date: A.date,
      time,
      out,
      timed: true,
      name: txt(a.name, 60),
      guests,
      phone: txt(a.phone, 20),
      note: txt(a.note, 200),
      room: A.room,
      status: now ? 'Đang hoạt động' : 'Đã đặt',
      ownerName: staff,
      operatorName
    });
    save();
    return { ok: true };
  }

  if (a.type === 'status') {
    const b = db.bookings.find(x => x.id === a.id);
    if (!b) return { error: 'Không tìm thấy lượt đặt.' };
    if (deny(b.room)) return { error: 'Admin đang khóa thao tác này.' };
    if (a.status === 'Đang hoạt động' && !b.stack && b.date === td) {
      const ch = db.bookings.find(x => x.stack === b.id && ACTIVE.includes(x.status));
      if (ch) return { error: `${b.room} đang có khách ghép "${who(ch)}" chưa trả phòng.` };
    }
    if (!['Đã đặt', 'Đang hoạt động', 'Hoàn thành', 'Hủy'].includes(a.status)) return { error: 'Trạng thái sai.' };
    b.status = a.status;
    b.operatorName = u.name;
    let suggest = null;
    if (a.status === 'Hoàn thành' && b.room) {
      const idx = db.history.filter(h => !h.walkin).length + 1;
      db.history.push({
        n: b.walkin ? null : idx,
        room: b.room,
        date: b.date,
        name: b.name || (b.walkin ? 'Khách đến thẳng' : ''),
        staff: b.ownerName,
        operator: b.operatorName || b.ownerName,
        guests: b.guests || 0,
        walkin: !!b.walkin
      });
    }
    if ((a.status === 'Hoàn thành' || a.status === 'Hủy') && b.room && b.date === td && !b.stack) {
      const r = rooms().find(x => x.name === b.room);
      const w = r && !r.off && db.bookings.filter(x => x.status === 'Hàng chờ' && x.date === td).sort((x, y) => x.id - y.id).find(x => level(r, x.guests) === 'ok');
      if (w) suggest = { id: w.id, name: who(w), guests: w.guests, time: w.timed ? w.time : 'không hẹn giờ', room: r.name };
    }
    save();
    return { ok: true, suggest };
  }

  if (a.type === 'edit') {
    const b = db.bookings.find(x => x.id === a.id);
    if (!b) return { error: 'Không tìm thấy lượt đặt.' };
    if (deny(b.room)) return { error: 'Admin đang khóa thao tác này.' };
    const guests = Number(a.guests) || 0, time = txt(a.time, 5);
    if (!b.walkin && (!Number.isInteger(guests) || guests < 1 || guests > 50)) return { error: 'Số khách 1–50.' };
    if (time && !validT(time)) return { error: 'Giờ chưa hợp lệ.' };
    if (b.stack) {
      const out = txt(a.out, 5), A = db.bookings.find(x => x.id === b.stack);
      if (!validT(out) || toMin(out) <= toMin(time || b.time)) return { error: 'Giờ check-out chưa hợp lệ.' };
      if (A && toMin(A.time) - toMin(out) < 60) return { error: `Phải check-out trước khách đặt phòng (${A.time}) ít nhất 1 giờ.` };
      b.out = out;
    }
    if (a.room && a.room !== b.room && b.status !== 'Hàng chờ' && !b.stack) {
      const r = rooms().find(x => x.name === a.room);
      if (!r || r.off) return { error: 'Phòng đang sửa chữa.' };
      if (deny(r.name)) return { error: `${r.name} đã bị Admin khóa.` };
      if (!isFree(b.date, r.name, b.id)) return { error: `${r.name} đã có lượt đặt.` };
      if (level(r, guests) !== 'ok' && !a.force) return { warn: `⚠ ${r.name} chưa tối ưu cho ${guests} khách. Vẫn đổi?` };
      b.room = r.name;
    }
    b.name = txt(a.name, 60);
    b.guests = guests;
    if (time) { b.time = time; b.timed = true; }
    b.phone = txt(a.phone, 20);
    b.note = txt(a.note, 200);
    if (txt(a.staff, 40)) b.ownerName = txt(a.staff, 40);
    // Cập nhật người thực hiện chỉnh sửa/thao tác gần nhất
    b.operatorName = u.name;
    save();
    return { ok: true };
  }

  if (a.type === 'extend') {
    const b = db.bookings.find(x => x.id === a.id);
    if (!b || b.status !== 'Đã đặt') return { error: 'Không áp dụng.' };
    if (deny(b.room)) return { error: 'Admin đang khóa thao tác này.' };
    b.extra = (b.extra || 0) + 30;
    b.operatorName = u.name;
    save();
    return { ok: true };
  }
  if (a.type === 'wext') {
    const b = db.bookings.find(x => x.id === a.id);
    if (!b || b.status !== 'Hàng chờ') return { error: 'Không áp dụng.' };
    if (deny()) return { error: 'Admin đang khóa thao tác này.' };
    b.wExtra = (b.wExtra || 0) + 60;
    b.operatorName = u.name;
    save();
    return { ok: true };
  }
  if (a.type === 'clearnotes') { db.notes = []; save(); return { ok: true }; }
  if (a.type === 'cleanup') {
    if (u.role !== 'admin') return { error: 'Chỉ quản lý được dọn dẹp dữ liệu.' };
    if (a.scope === 'hist30') {
      const cut = vn(new Date(Date.now() - 30 * 86400000)).slice(0, 10);
      db.history = db.history.filter(h => h.date >= cut);
      let k = 1;
      db.history.forEach(h => { if (!h.walkin) h.n = k++; });
    } else if (a.scope === 'histall') db.history = [];
    else if (a.scope === 'deep') { db.bookings = []; db.history = []; db.notes = []; }
    else return { error: 'Tùy chọn sai.' };
    save();
    return { ok: true };
  }
  if (a.type === 'settings') {
    if (u.role !== 'admin') return { error: 'Chỉ quản lý được đổi cài đặt.' };
    if (a.hold !== undefined) db.settings.hold = Math.min(12, Math.max(0.25, Number(a.hold) || 1));
    if (a.maxUsers !== undefined) db.settings.maxUsers = Math.min(50, Math.max(1, Math.round(Number(a.maxUsers) || 10)));
    if (a.lock === 'all' || a.lock === 'admin') db.settings.lock = a.lock;
    if (a.maint !== undefined) {
      db.settings.maint = !!a.maint;
      db.settings.maintMsg = txt(a.maintMsg, 200);
      if (db.settings.maint) for (const [k, s] of SESS) if (s.role !== 'admin') SESS.delete(k);
    }
    if (a.kick) for (const [k, s] of SESS) if (s.role !== 'admin') SESS.delete(k);
    if (a.rooms && typeof a.rooms === 'object') {
      const nr = {};
      for (const r of ROOMS) {
        const c = a.rooms[r.name] || {};
        const min = Math.min(60, Math.max(1, Math.round(+c.min) || r.min));
        const max = Math.min(60, Math.max(min, Math.round(+c.max) || r.max));
        nr[r.name] = { min, max, off: !!c.off, lock: !!c.lock };
      }
      db.settings.rooms = nr;
    }
    if (a.theme && typeof a.theme === 'object') {
      const th = { title: txt(a.theme.title, 60), ch: Math.min(320, Math.max(110, Math.round(+a.theme.ch) || 184)), cw: Math.min(300, Math.max(110, Math.round(+a.theme.cw) || 195)), logoV: (db.settings.theme || {}).logoV || 0 };
      for (const k of ['dk', 'blue', 'hd', 'g', 'o', 'r']) if (/^#[0-9a-f]{6}$/i.test(a.theme[k] || '')) th[k] = a.theme[k];
      db.settings.theme = th;
    }
    if (a.logo === 'reset') { delete db.settings.logoData; db.settings.theme.logoV = Date.now(); }
    else if (typeof a.logo === 'string' && a.logo.startsWith('data:image/') && a.logo.length < 150000) {
      db.settings.logoData = a.logo;
      db.settings.theme.logoV = Date.now();
    }
    save();
    return { ok: true };
  }
  return { error: 'Lệnh không hợp lệ.' };
}

tick();
server.listen(PORT, '0.0.0.0', () => console.log('Dang chay: http://localhost:' + PORT));