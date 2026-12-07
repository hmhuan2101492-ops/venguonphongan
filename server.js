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
const EMBED_HTML = `<!DOCTYPE html>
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
body{margin:0;font-family:'Inter',-apple-system,BlinkMacSystemFont,sans-serif;font-size:14px;line-height:1.45;background:var(--bg);color:var(--text);overflow-x:hidden;-webkit-font-smoothing:antialiased;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
[hidden]{display:none!important}
.brand{background:var(--surface);display:flex;align-items:center;gap:14px;padding:12px 24px;border-bottom:1px solid var(--border);box-shadow:var(--shadow-xs)}
.brand img{height:52px;width:52px;object-fit:contain;border-radius:50%;border:2px solid #fef3c7;background:#fff;box-shadow:0 2px 8px rgba(0,0,0,.06);flex-shrink:0}
.brand-text{display:flex;flex-direction:column;gap:2px}
.brand h1{margin:0;font-family:'Plus Jakarta Sans',sans-serif;font-size:clamp(16px,2.2vw,22px);font-weight:800;color:var(--text);letter-spacing:-0.02em;line-height:1.2}
.brand-sub{font-size:12px;color:var(--muted);font-weight:500}
.sp{flex:1}
#who{display:inline-flex;align-items:center;gap:8px;font-size:13px;font-weight:600;color:var(--text);background:#f1f5f9;border:1px solid var(--border);padding:6px 12px;border-radius:99px;text-align:right;line-height:1.25}
#who small{display:inline-block;font-size:11px;font-weight:600;color:var(--dk);background:#ccfbf1;padding:1px 7px;border-radius:99px;margin-left:4px}
nav{background:var(--dk);display:flex;align-items:center;gap:6px;padding:8px 24px;flex-wrap:wrap;box-shadow:0 2px 6px rgba(15,23,42,.08);position:sticky;top:0;z-index:15}
.tab{padding:8px 16px;border:0;border-radius:10px;background:rgba(255,255,255,.12);color:rgba(255,255,255,.92);font-family:'Inter',sans-serif;font-size:13px;font-weight:600;cursor:pointer;transition:all .18s ease;display:inline-flex;align-items:center;gap:6px}
.tab:hover{background:rgba(255,255,255,.22);color:#fff}
.tab.on{background:#fff;color:var(--dk);font-weight:700;box-shadow:0 2px 8px rgba(0,0,0,.12)}
.bdg{background:var(--r);color:#fff;border-radius:99px;padding:1px 7px;font-size:11px;font-weight:700;margin-left:2px}
main{max-width:1640px;margin:0 auto;padding:18px 24px 32px}
.bar{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:10px 14px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:16px;box-shadow:var(--shadow-xs)}
.btn{padding:8px 14px;border:1px solid transparent;border-radius:10px;background:var(--dk);color:#fff;cursor:pointer;font-family:'Inter',sans-serif;font-weight:600;font-size:13px;line-height:1.2;display:inline-flex;align-items:center;justify-content:center;gap:6px;transition:all .15s ease;box-shadow:0 1px 2px rgba(0,0,0,.06)}
.btn:hover{filter:brightness(1.06);transform:translateY(-1px)}
.btn.g{background:var(--g);color:#fff}.btn.o{background:var(--o);color:#fff}.btn.r{background:var(--r);color:#fff}
.btn.w{background:#fff;color:#334155;border:1px solid #cbd5e1;box-shadow:none}
input,select,textarea{font-family:'Inter',sans-serif;font-size:13px;padding:8px 11px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;color:var(--text);max-width:100%}
input[type=date].d{font-size:14px;font-weight:700;background:#fefce8;border-color:#fde047;color:#854d0e;cursor:pointer}
input[type=checkbox]{width:16px;height:16px;accent-color:var(--dk);cursor:pointer;vertical-align:middle}
input[type=color]{padding:2px;width:44px;height:32px;border-radius:8px;cursor:pointer}
#cnt,#hs{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
.chip{background:#f8fafc;border:1px solid var(--border);border-radius:99px;padding:5px 12px;font-size:12px;font-weight:600;color:#334155;display:inline-flex;align-items:center;gap:6px}
.dot{display:inline-block;width:9px;height:9px;border-radius:50%}.dot.g{background:var(--g)}.dot.o{background:var(--o)}.dot.r{background:var(--r)}.dot.x{background:#94a3b8}
.wrap{display:flex;gap:16px;align-items:flex-start}.wrap>*{min-width:0}
.big{width:118px;flex:none;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);text-align:center;overflow:hidden;box-shadow:var(--shadow-sm)}
.big div:first-child{background:var(--dk);color:#fff;font-family:'Plus Jakarta Sans',sans-serif;font-size:12px;font-weight:700;letter-spacing:.08em;padding:8px 6px}
.big div:last-child{font-family:'Plus Jakarta Sans',sans-serif;font-size:48px;font-weight:800;color:var(--text);padding:16px 0 18px;line-height:1}
.grid{flex:1;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(var(--cw,195px),46%),1fr));gap:12px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);min-width:0;min-height:var(--ch,184px);display:flex;flex-direction:column;cursor:pointer;overflow:hidden;box-shadow:var(--shadow-xs)}
.card .h{background:var(--hd);color:#0f172a;font-family:'Plus Jakarta Sans',sans-serif;font-weight:800;font-size:13px;padding:8px 10px;border-bottom:1px solid var(--border);display:flex;align-items:center;justify-content:space-between;gap:4px}
.nvb{font-size:10.5px;font-weight:700;background:#fff;color:var(--dk);border:1px solid #cbd5e1;border-radius:99px;padding:2px 7px;cursor:pointer;white-space:nowrap}
.sl{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;flex:1;scrollbar-width:none}.sl::-webkit-scrollbar{display:none}
.slide{min-width:100%;scroll-snap-align:start;display:flex;flex-direction:column}
.card .s{color:#fff;text-align:center;font-weight:700;font-size:11px;letter-spacing:.04em;padding:4px 8px;text-transform:uppercase}
.card .b{padding:10px;font-size:12.5px;line-height:1.45;flex:1;white-space:pre-wrap;word-break:break-word;color:#1e293b}
.TRONG{border-color:#bbf7d0}.TRONG .s{background:var(--g)}.TRONG .b{background:#f0fdf4;color:#166534}
.DAT{border-color:#fde68a}.DAT .s{background:var(--o)}.DAT .b{background:#fffbeb;color:#78350f}
.CO{border-color:#fecaca}.CO .s{background:var(--r)}.CO .b{background:#fef2f2;color:#7f1d1d}
.ST .s{background:#7c3aed}.ST .b{background:#f5f3ff;color:#4c1d95}
.OFF{border-color:#cbd5e1}.OFF .s{background:#64748b}.OFF .b{background:#f1f5f9;color:#475569}
@keyframes bl{0%,100%{background:#dc2626;color:#fff}50%{background:#facc15;color:#7f1d1d}}
@keyframes bo{0%,100%{box-shadow:0 0 0 2px #dc2626}50%{box-shadow:0 0 0 2px #facc15}}
.late .s{animation:bl 1s infinite}.late{animation:bo 1s infinite}
.side{width:315px;flex:none}
.box{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);margin-bottom:14px;overflow:hidden;box-shadow:var(--shadow-xs)}
.box h3{margin:0;padding:10px 14px;background:linear-gradient(135deg,#f59e0b 0%,#ea580c 100%);color:#fff;font-family:'Plus Jakarta Sans',sans-serif;font-size:13px;font-weight:700}
.box .i{padding:11px 13px;border-top:1px solid #f1f5f9;font-size:12.5px;line-height:1.5;color:#334155}
.box .i select{width:100%;margin:7px 0 6px;padding:6px 9px;font-size:12px;background:#f8fafc}
.box .i .btn{padding:6px 11px;font-size:12px}
#mng,#hist{overflow-x:auto}
table{border-collapse:separate;border-spacing:0;width:100%;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);overflow:hidden;box-shadow:var(--shadow-xs)}
#mng table,#hist table{min-width:900px}
th{background:#f1f5f9;color:#334155;font-weight:700;font-size:12px;text-transform:uppercase;padding:11px 10px;border-bottom:1px solid var(--border)}
td{padding:10px;border-bottom:1px solid #f1f5f9;text-align:center;font-size:13px}
td.l{text-align:left}
.t-cho{background:#fffbeb}.t-dat{background:#eff6ff}.t-hoat{background:#fef2f2}.t-xong{background:#f0fdf4}.t-huy{background:#f8fafc;color:#94a3b8}.t-ex{background:#f1f5f9;color:#64748b}
#modal{position:fixed;inset:0;background:rgba(15,23,42,.55);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:16px;z-index:40}
#mb{background:var(--surface);border:1px solid var(--border);border-radius:18px;padding:20px 22px;width:460px;max-width:100%;max-height:92dvh;overflow:auto;box-shadow:var(--shadow-lg)}
#mb h2{margin:0 0 12px;font-family:'Plus Jakarta Sans',sans-serif;font-size:17px;font-weight:800;color:var(--dk)}
#mb label{display:block;font-size:12px;font-weight:600;color:#475569;margin:10px 0 4px}
#mb input:not([type=checkbox]),#mb select,#mb textarea{width:100%}
#mb .row{display:flex;gap:8px;flex-wrap:wrap;margin-top:16px}
.hint{font-size:12px;color:#475569;background:#f8fafc;border:1px solid var(--border);border-radius:8px;padding:7px 10px;margin-top:6px}
.late-box{background:#fffbeb;border:1px solid #f59e0b;border-left:4px solid #dc2626;padding:10px 12px;border-radius:10px;margin:10px 0;font-size:13px}
.op-tag{display:inline-flex;align-items:center;gap:6px;background:#f0fdfa;border:1px solid #99f6e4;color:#0f766e;font-size:12px;font-weight:600;padding:6px 10px;border-radius:8px;margin-top:8px;width:100%}
#login{position:fixed;inset:0;background:linear-gradient(135deg,#0f766e 0%,#115e59 55%,#134e4a 100%);display:flex;align-items:center;justify-content:center;padding:16px;z-index:50;overflow:auto}
#login .box{width:380px;max-width:100%;padding:28px 26px;text-align:center;border-radius:20px;box-shadow:var(--shadow-lg)}
#login h2{margin:12px 0 4px;font-family:'Plus Jakarta Sans',sans-serif;font-size:19px;font-weight:800}
#login input{width:100%;margin-top:10px;padding:10px 12px}
#login .btn{width:100%;margin-top:14px;padding:11px;font-size:14px}
#err{color:#dc2626;font-size:12.5px;font-weight:600;margin-top:8px;min-height:18px}
#toast{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);background:#0f172a;color:#fff;padding:10px 18px;border-radius:12px;font-size:13px;font-weight:500;z-index:60;max-width:92vw}
#alerts{position:sticky;top:49px;z-index:12}
.al{background:#fffbeb;border-bottom:1px solid #fde68a;border-left:4px solid #f59e0b;padding:9px 20px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;font-weight:500}
.al.pri{background:#fef2f2;border-bottom-color:#fecaca;border-left-color:#dc2626;color:#7f1d1d}
.al span{flex:1;min-width:200px}
#notes{position:fixed;right:16px;bottom:16px;z-index:55;display:flex;flex-direction:column;gap:8px;max-width:340px}
#notes div{background:#0f172a;color:#fff;padding:11px 14px;border-radius:12px;font-size:12.5px;display:flex;gap:10px;align-items:flex-start}
#notes b{cursor:pointer;color:#94a3b8}
@media(max-width:920px){.wrap{flex-direction:column}.side{width:100%}}
</style>
</head>
<body>
<div id="login"><div class="box"><img src="/logo.png" style="width:92px;height:92px;object-fit:contain;border-radius:50%;border:2px solid #fef3c7;box-shadow:0 4px 12px rgba(0,0,0,.08)"><h2>QUÁN ĂN GIA ĐÌNH VỀ NGUỒN</h2><div style="color:#64748b;font-size:13px">Hệ thống Quản lý Phòng VIP &amp; Đặt bàn</div><input id="ln" placeholder="Tên nhân viên đăng nhập *" autocomplete="name"><input id="lp" type="password" placeholder="Mật khẩu *"><div id="err"></div><button class="btn" id="lgo">Đăng nhập hệ thống</button></div></div>
<div class="brand"><img src="/logo.png" alt="Logo Về Nguồn"><div class="brand-text"><h1>QUÁN ĂN GIA ĐÌNH VỀ NGUỒN</h1><span class="brand-sub">Hệ thống điều phối phòng VIP &amp; đặt bàn trực tuyến</span></div><div class="sp"></div><div id="who"></div><button class="btn w" id="lout">Thoát</button></div>
<nav><button class="tab on" data-t="map">🏠 Phòng</button><button class="tab" data-t="mng">📋 Quản lý <span class="bdg" id="bdg" hidden>0</span></button><button class="tab" data-t="hist">📊 Lịch sử</button><button class="tab" data-t="cfg" id="tabcfg" hidden>⚙️ Cài đặt</button></nav>
<div id="lockbar" hidden style="background:#fef3c7;border-bottom:1px solid #f59e0b;padding:8px 20px;font-weight:700;color:#92400e;font-size:13px"></div>
<div id="alerts"></div><div id="notes"></div><div id="toast" hidden></div>
<main>
  <section id="map">
    <div class="bar"><button class="btn w" id="prev">◀</button><input type="date" id="day" class="d"><button class="btn w" id="next">▶</button><button class="btn w" id="tod">Hôm nay</button><button class="btn g" id="newb">＋ Đặt phòng</button><button class="btn o" id="neww">＋ Khách chờ</button><button class="btn r" id="walk">🚶 Khách đến thẳng</button><span id="cnt"></span></div>
    <div class="wrap"><div class="big"><div>NGÀY</div><div id="dn">--</div></div><div class="grid" id="grid"></div><div class="side"><div class="box"><h3 id="wh">⏳ KHÁCH CHỜ</h3><div id="wl"></div></div><div class="box" id="exb" hidden><h3 style="background:linear-gradient(135deg,#64748b,#475569)">⏰ ĐÃ QUÁ HẠN (HỦY TỰ ĐỘNG)</h3><div id="ex"></div></div></div></div>
  </section>
  <section id="mng" hidden>
    <div class="bar"><input type="date" id="mday" class="d"><label style="display:inline-flex;align-items:center;gap:6px;font-weight:600;cursor:pointer"><input type="checkbox" id="mall"> Tất cả các ngày</label><button class="btn g" id="newm">＋ Thêm mới</button></div>
    <table><thead><tr><th>Ngày</th><th>Giờ</th><th>Khách</th><th>Số khách</th><th>Phòng</th><th>NV booking</th><th>NV thao tác</th><th>Ghi chú</th><th>Trạng thái</th><th>Thao tác</th></tr></thead><tbody id="mt"></tbody></table>
  </section>
  <section id="hist" hidden>
    <div class="bar"><button class="btn" id="exp">📥 Xuất Excel (.xlsx)</button><span id="hs"></span></div>
    <table><thead><tr><th>STT</th><th>Phòng số</th><th>Ngày tháng năm</th><th>Tên khách</th><th>Nhân viên đặt</th><th>Nhân viên thao tác</th><th>Số lượng khách</th></tr></thead><tbody id="hb"></tbody></table>
  </section>
  <section id="cfg" hidden><div id="cfgx"></div></section>
</main>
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
const req=(u,o={})=>fetch(u,o);
async function api(u,b){const h={'x-token':T};if(b)h['Content-Type']='application/json';const r=await req(u,{method:b?'POST':'GET',headers:h,body:b?JSON.stringify(b):undefined});const d=await r.json();if(r.status===401){T='';sessionStorage.removeItem('tk');showLogin(d.error||'Vui lòng đăng nhập');throw 0}if(!r.ok)throw new Error(d.error||'Lỗi');return d}
function showLogin(msg){$('#login').hidden=false;$('#err').textContent=msg||'';setTimeout(()=>$('#ln').focus(),50)}
async function login(){$('#err').textContent='';try{const d=await api('/api/login',{name:$('#ln').value,password:$('#lp').value});T=d.token;LA=Date.now();sessionStorage.tk=T;sessionStorage.la=LA;$('#lp').value='';$('#login').hidden=true;await load()}catch(e){if(e)$('#err').textContent=e.message}}
$('#lgo').onclick=login;$('#lp').onkeydown=e=>e.key==='Enter'&&login();$('#ln').onkeydown=e=>e.key==='Enter'&&$('#lp').focus();
$('#lout').onclick=async()=>{try{await api('/api/logout',{})}catch(e){}T='';sessionStorage.removeItem('tk');showLogin()};
document.querySelectorAll('.tab').forEach(b=>b.onclick=()=>{document.querySelectorAll('.tab').forEach(x=>x.classList.toggle('on',x===b));['map','mng','hist','cfg'].forEach(id=>$('#'+id).hidden=id!==b.dataset.t);if(b.dataset.t==='cfg')renderCfg()});
const shift=n=>{const d=new Date(day+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);day=d.toISOString().slice(0,10);render();renderManage()};
$('#prev').onclick=()=>shift(-1);$('#next').onclick=()=>shift(1);$('#tod').onclick=()=>{day=S.today;render();renderManage()};$('#day').onchange=e=>{day=e.target.value;render();renderManage()};
$('#newb').onclick=()=>openBook('');$('#neww').onclick=()=>openBook('',1);$('#walk').onclick=()=>openWalk();
$('#exp').onclick=async()=>{const r=await req('/api/export',{headers:{'x-token':T}});if(!r.ok)return toast('Hết phiên, hãy đăng nhập lại');const u=URL.createObjectURL(await r.blob()),a=document.createElement('a');a.href=u;a.download='lich-su-dat-phong.xlsx';a.click();URL.revokeObjectURL(u)};
const nmc=b=>b.name||(b.walkin?'🚶 Khách đến thẳng':'(không tên)');
const isAdmin=()=>S.me.role==='admin';
const freeOn=(date,rn,ex)=>!(S.rooms.find(r=>r.name===rn)||{}).off&&!S.bookings.some(b=>b.id!==ex&&!b.stack&&b.room===rn&&b.date===date&&ACT.includes(b.status));
const lateInfo=b=>{if(b.status!=='Đã đặt'||b.date!==S.today)return null;const l=mn(S.now)-mn(b.time);return l>=0?Math.max(0,Math.round(S.settings.hold*60-l+(b.extra||0))):null};
const staffCardText=b=>{const op=b.operatorName||b.ownerName;return op&&op!==b.ownerName?'👤 NV đặt: '+b.ownerName+'\n✍️ NV thao tác: '+op:'👤 NV đặt: '+b.ownerName+' (✍️ '+op+')'};
function render(){const busy=document.activeElement&&['SELECT','INPUT'].includes(document.activeElement.tagName)&&document.activeElement.closest('#wl,#hist');
 $('#who').innerHTML='👤 '+esc(S.me.name)+'<small>'+(isAdmin()?'Admin':'Nhân viên')+'</small>';$('#day').value=day;$('#dn').textContent=+day.slice(8);let t=0,d=0,c=0;
 const sc={};document.querySelectorAll('#grid .card').forEach(c=>sc[c.dataset.r]=c.querySelector('.sl').scrollLeft);
 $('#grid').innerHTML=S.rooms.map(r=>{const b=S.bookings.find(x=>x.room===r.name&&!x.stack&&x.date===day&&ACT.includes(x.status));const k=!b?(r.off?'OFF':'TRONG'):b.status==='Đang hoạt động'?'CO':'DAT';k=='TRONG'?t++:k=='DAT'?d++:k=='CO'?c++:0;
  const li=b&&lateInfo(b),lab=li!==null&&b?'⏰ ĐẾN GIỜ! Khách đã đến chưa? (còn '+li+' ph)':{TRONG:'TRỐNG',DAT:'ĐÃ ĐẶT',CO:'CÓ KHÁCH',OFF:'🔧 SỬA CHỮA'}[k];
  const body=b?[nmc(b)+' · '+(b.guests?b.guests+' khách':'chưa rõ số khách'),'🕒 '+b.time,b.phone&&'📞 '+b.phone,staffCardText(b),b.note&&'📝 '+b.note].filter(Boolean).map(esc).join('\n'):(r.off?'Tạm đóng (sửa chữa)\n':'Trống\n')+'('+r.min+'–'+r.max+' khách'+(r.pref?', ưu tiên '+r.pref+'–'+r.max:'')+')';
  const ch=b&&S.bookings.find(x=>x.stack===b.id&&ACT.includes(x.status)),sl=['<div class="slide" data-id="'+(b?b.id:'')+'"><div class="s">'+(ch?'Ca 2 · ':'')+lab+'</div><div class="b">'+body+'</div></div>'];
  if(ch){const ov=ch.status==='Đang hoạt động'&&day===S.today&&mn(S.now)>=mn(ch.out);sl.unshift('<div class="slide ST'+(ov?' late':'')+'" data-id="'+ch.id+'"><div class="s">Ca 1 · '+(ov?'🚨 ĐẾN GIỜ CHECK-OUT':ch.status==='Đang hoạt động'?'GHÉP · CÓ KHÁCH':'GHÉP · ĐÃ ĐẶT')+'</div><div class="b">'+[nmc(ch)+' · '+ch.guests+' khách','🕒 '+ch.time+' → '+ch.out,ch.phone&&'📞 '+ch.phone,staffCardText(ch),ch.note&&'📝 '+ch.note].filter(Boolean).map(esc).join('\n')+'</div></div>')}
  return'<div class="card '+k+(li!==null&&b?' late':'')+'" data-r="'+r.name+'"><div class="h"><span>'+r.name+(r.lock?' 🔒':'')+'</span>'+(ch?'<span class="nvb">◀ Ca 1 | Ca 2 ▶</span>':'')+'</div><div class="sl">'+sl.join('')+'</div></div>'}).join('');
 document.querySelectorAll('#grid .card').forEach(c=>{if(sc[c.dataset.r])c.querySelector('.sl').scrollLeft=sc[c.dataset.r]});
 $('#cnt').innerHTML='<span class="chip"><i class="dot g"></i>Trống '+t+'</span> <span class="chip"><i class="dot o"></i>Đã đặt '+d+'</span> <span class="chip"><i class="dot r"></i>Có khách '+c+'</span>';
 if(!busy){const W=S.bookings.filter(b=>b.status==='Hàng chờ'&&b.date===day).sort((a,b)=>a.id-b.id);$('#wh').textContent='⏳ KHÁCH CHỜ '+fmt(day)+' ('+W.length+') – đến trước xếp trước';
  $('#wl').innerHTML='<div class="i"><button class="btn o" style="width:100%" onclick="openBook(\'\',1)">＋ Thêm khách chờ</button></div>'+(W.map((b,i)=>{const fr=order(S.rooms).filter(r=>freeOn(day,r.name,b.id));const op=b.operatorName||b.ownerName;return'<div class="i"><span style="float:right;font-size:11px;color:#64748b">🕓 tạo '+(b.cHM||'--')+'</span><b>'+(i+1)+'. '+esc(nmc(b))+'</b> · '+b.guests+' khách · '+(b.timed?'🕒'+b.time:'<i>không hẹn giờ (chờ tối đa 1 giờ)</i>')+'<br>👤 Đặt: <b>'+esc(b.ownerName)+'</b>'+(op!==b.ownerName?' · ✍️ Nhập: <b>'+esc(op)+'</b>':'')+' '+(b.phone?'· 📞'+esc(b.phone):'')+' '+(b.note?'<br>📝 '+esc(b.note):'')+'<br>'+(fr.length?'<select id="as'+b.id+'"><option value="auto">🎲 Ngẫu nhiên (nhỏ trước)</option>'+fr.map(r=>'<option value="'+r.name+'">'+r.name+(lvl(r,b.guests)==='ok'?'':' ⚠')+'</option>').join('')+'</select> <button class="btn g" onclick="assign('+b.id+')">Xếp</button>':'<i>Hết phòng trống</i>')+' <button class="btn r" onclick="cancelW('+b.id+')">Hủy</button></div>'}).join('')||'<div class="i" style="color:#64748b;text-align:center">Không có khách chờ</div>');
  const X=S.bookings.filter(b=>b.status==='Quá hạn'&&b.date===day);$('#exb').hidden=!X.length;$('#ex').innerHTML=X.map(b=>'<div class="i">'+esc(nmc(b))+' · '+b.room+' · '+b.time+' · NV đặt: '+esc(b.ownerName)+(b.operatorName&&b.operatorName!==b.ownerName?' (NV nhập: '+esc(b.operatorName)+')':'')+'</div>').join('')}
 if(!busy){$('#hb').innerHTML=[...S.history].reverse().map(h=>'<tr class="'+(h.walkin?'t-ex':'')+'"><td>'+(h.walkin?'—':h.n)+'</td><td><b>'+h.room.replace('PHÒNG ','')+'</b></td><td>'+fmt(h.date)+'</td><td class="l">'+esc(h.name||'')+(h.walkin?' <i>🚶 đến thẳng – không tính KPI</i>':'')+'</td><td>'+esc(h.staff)+'</td><td>'+esc(h.operator||h.staff)+'</td><td>'+(h.guests||'—')+'</td></tr>').join('')||'<tr><td colspan="7" style="color:#64748b;padding:24px">Chưa có lượt nào hoàn thành</td></tr>';
  const K=S.history.filter(h=>!h.walkin),by={};K.forEach(h=>by[h.staff]=(by[h.staff]||0)+1);$('#hs').innerHTML='<span class="chip">Tổng (tính KPI): <b>'+K.length+'</b> lượt</span> <span class="chip">Đến thẳng: <b>'+(S.history.length-K.length)+'</b></span> '+Object.entries(by).map(([k,v])=>'<span class="chip">'+esc(k)+': <b>'+v+'</b></span>').join(' ');}}
window.assign=(id,p)=>act({type:'assign',id,room:$('#'+(p||'as')+id).value});
window.cancelW=id=>confirm('Hủy khách chờ này?')&&act({type:'status',id,status:'Hủy'});
const M=$('#modal'),MB=$('#mb'),closeM=()=>{M.hidden=true};window.closeM=closeM;M.onclick=e=>{if(e.target===M)closeM()};
const fields=b=>'<div class="op-tag">✍️ Nhân viên thao tác (tài khoản đăng nhập): <b>'+esc(b?.operatorName||S.me.name)+'</b></div><label>Tên khách (không bắt buộc)</label><input id="m_n" value="'+esc(b?.name)+'"><label>Nhân viên booking <small>(người nhận đặt – có thể khác NV thao tác)</small></label><input id="m_s" placeholder="'+esc(S.me.name)+'" value="'+esc(b?.ownerName)+'"><label>Số lượng khách *</label><input id="m_g" type="number" min="1" max="50" value="'+(b?.guests||'')+'"><label>Giờ đặt <small>(khách chờ: bỏ trống nếu không hẹn giờ)</small></label><input id="m_t" type="time" value="'+(b&&(b.status!=='Hàng chờ'||b.timed)?b.time:'')+'"><label>SĐT (nếu có)</label><input id="m_p" value="'+esc(b?.phone)+'"><label>Ghi chú</label><textarea id="m_o" rows="2">'+esc(b?.note)+'</textarea>';
const val=()=>({name:$('#m_n').value,staff:$('#m_s').value,guests:$('#m_g').value,time:$('#m_t').value,phone:$('#m_p').value,note:$('#m_o').value});
function openBook(rn,wait){const opts=S.rooms.filter(r=>!r.off).map(r=>'<option value="'+r.name+'" '+(r.name===rn?'selected':'')+'>'+r.name+' ('+r.min+'–'+r.max+' khách)</option>').join('');
 MB.innerHTML='<h2>'+(wait?'➕ Thêm khách chờ':'➕ Đặt phòng')+' – '+fmt(day)+'</h2>'+fields()+(wait?'':'<label>Phòng</label><select id="m_r"><option value="auto">🎲 Tự chọn phòng trống phù hợp</option>'+opts+'</select>')+'<div class="hint" id="m_h"></div><div class="row">'+(wait?'':'<button class="btn o" id="b_d">Đặt trước</button><button class="btn r" id="b_n">⚡ Nhận khách ngay</button>')+'<button class="btn" id="b_w">⏳ Hàng chờ</button><button class="btn w" onclick="closeM()">Đóng</button></div>';
 const upd=()=>{const g=+$('#m_g').value||0,r=S.rooms.find(x=>x.name===($('#m_r')||{}).value);$('#m_h').textContent=!g?'':r?({off:'Phòng đang tắt.',over:'⚠ Vượt quá sức chứa tối đa ('+r.max+').',warn:'⚠ Ít hơn tối thiểu ('+r.min+' khách).',manager:'⚠ Phòng 20 khách cho dưới 12 khách.',ok:'✓ Phù hợp.'}[lvl(r,g)]):'Hệ thống sẽ tự chọn phòng trống nhỏ nhất phù hợp.'};
 $('#m_g').oninput=upd;if($('#m_r'))$('#m_r').onchange=upd;
 if($('#b_d'))$('#b_d').onclick=()=>go({type:'add',mode:'book',date:day,room:$('#m_r').value,...val()});
 if($('#b_n'))$('#b_n').onclick=()=>go({type:'add',mode:'now',date:day,room:$('#m_r').value,...val()});
 $('#b_w').onclick=()=>go({type:'add',mode:'wait',date:day,...val()});M.hidden=false}
function openEdit(b){const li=lateInfo(b),opts=S.rooms.filter(r=>!r.off).map(r=>'<option value="'+r.name+'" '+(r.name===b.room?'selected':'')+'>'+r.name+' ('+r.min+'–'+r.max+' khách)</option>').join('');
 const canStack=!b.stack&&b.status==='Đã đặt'&&!S.bookings.some(x=>x.stack===b.id&&ACT.includes(x.status))&&mn(b.time)>=180;
 const op=b.operatorName||b.ownerName;
 MB.innerHTML='<h2>'+esc(nmc(b))+' · '+(b.room||'Hàng chờ')+(b.stack?' (ghép)':'')+'</h2><div style="font-size:12.5px;color:#475569;margin-bottom:6px">👤 NV booking: <b>'+esc(b.ownerName)+'</b> · ✍️ NV thao tác: <b>'+esc(op)+'</b></div>'+(li!==null?'<div class="late-box"><b>⏰ ĐẾN GIỜ ĐẶT ('+b.time+')!</b> Khách đã đến chưa? Còn <b>'+li+' phút</b> trước khi tự hủy.<br><button class="btn g" style="margin-top:6px" id="e_in">✓ Đã đến – Nhận phòng</button> <button class="btn o" style="margin-top:6px" id="e_ex">⏰ Chờ thêm 30p</button></div>':'')+fields()+(b.stack?'<label>Giờ check-out *</label><input id="m_out" type="time" value="'+(b.out||'')+'">':b.room?'<label>Đổi phòng</label><select id="m_r">'+opts+'</select>':'')+'<div class="row"><button class="btn" id="e_sv">💾 Lưu</button>'+(b.status==='Đã đặt'&&li===null?'<button class="btn g" id="e_in2">✓ Nhận khách</button>':'')+(b.status==='Đang hoạt động'?'<button class="btn" style="background:#0284c7" id="e_ok">✔ Hoàn thành</button>':'')+(canStack?'<button class="btn" style="background:#7c3aed" id="e_st">➕ Xếp chồng/Ghép</button>':'')+(ACT.includes(b.status)?'<button class="btn r" id="e_ca">✕ Hủy</button>':'')+'<button class="btn w" onclick="closeM()">Đóng</button></div>';
 $('#e_sv').onclick=()=>go({type:'edit',id:b.id,room:($('#m_r')||{}).value,out:($('#m_out')||{}).value,...val()});
 if($('#e_in'))$('#e_in').onclick=()=>go({type:'status',id:b.id,status:'Đang hoạt động'});
 if($('#e_in2'))$('#e_in2').onclick=()=>go({type:'status',id:b.id,status:'Đang hoạt động'});
 if($('#e_ex'))$('#e_ex').onclick=()=>go({type:'extend',id:b.id});
 if($('#e_ok'))$('#e_ok').onclick=()=>go({type:'status',id:b.id,status:'Hoàn thành'});
 if($('#e_st'))$('#e_st').onclick=()=>openStack(b);
 if($('#e_ca'))$('#e_ca').onclick=()=>confirm('Hủy đặt phòng này?')&&go({type:'status',id:b.id,status:'Hủy'});M.hidden=false}
$('#grid').onclick=e=>{if(e.target.closest('.nvb')){const s=e.target.closest('.card').querySelector('.sl');s.scrollTo({left:s.scrollLeft>10?0:s.clientWidth,behavior:'smooth'});return}
 const sl=e.target.closest('.slide'),c=e.target.closest('.card');if(!c)return;const b=sl&&sl.dataset.id&&S.bookings.find(x=>x.id==sl.dataset.id);b?openEdit(b):openBook(c.dataset.r)};
const TC={'Hàng chờ':'t-cho','Đã đặt':'t-dat','Đang hoạt động':'t-hoat','Hoàn thành':'t-xong','Hủy':'t-huy','Quá hạn':'t-ex'};
function renderManage(force){if(!force&&document.activeElement&&document.activeElement.closest('#mng'))return;const md=$('#mday');if(!md.value)md.value=day;const all=$('#mall').checked;md.disabled=all;
 const list=S.bookings.filter(b=>all||b.date===md.value).sort((a,b)=>(a.date+a.time).localeCompare(b.date+b.time));
 $('#mt').innerHTML=list.map(b=>{const li=lateInfo(b),fr=b.status==='Hàng chờ'?order(S.rooms).filter(r=>freeOn(b.date,r.name,b.id)):[];
  let act='';if(b.status==='Hàng chờ')act=(fr.length?'<select id="ms'+b.id+'"><option value="auto">Ngẫu nhiên</option>'+fr.map(r=>'<option value="'+r.name+'">'+r.name+'</option>').join('')+'</select> <button class="btn g" onclick="assign('+b.id+',\'ms\')">Xếp</button> ':'')+'<button class="btn r" onclick="cancelW('+b.id+')">Hủy</button>';
  else if(b.status==='Đã đặt')act=(li!==null?'<button class="btn o" onclick="act({type:\'extend\',id:'+b.id+'})">+30p</button> ':'')+'<button class="btn g" onclick="act({type:\'status\',id:'+b.id+',status:\'Đang hoạt động\'})">Nhận khách</button> <button class="btn r" onclick="cancelW('+b.id+')">Hủy</button>';
  else if(b.status==='Đang hoạt động')act='<button class="btn" style="background:#0284c7" onclick="act({type:\'status\',id:'+b.id+',status:\'Hoàn thành\'})">Hoàn thành</button> <button class="btn r" onclick="cancelW('+b.id+')">Hủy</button>';
  return'<tr class="'+TC[b.status]+'"><td>'+fmt(b.date)+'</td><td>'+b.time+(b.stack?' → '+b.out:'')+'</td><td class="l"><b>'+esc(nmc(b))+'</b>'+(b.phone?'<br><small style="color:#475569">'+esc(b.phone)+'</small>':'')+'</td><td>'+(b.guests||'—')+'</td><td><b>'+(b.room||'—')+'</b>'+(b.stack?'<br><small style="color:#7c3aed;font-weight:600">ghép</small>':'')+'</td><td>'+esc(b.ownerName)+'</td><td>'+esc(b.operatorName||b.ownerName)+'</td><td class="l">'+esc(b.note)+'</td><td><b>'+(li!==null?'⏰ ĐẾN GIỜ (còn '+li+' ph)':b.status==='Quá hạn'?'Hủy – khách không đến':b.status)+'</b></td><td class="l">'+act+'</td></tr>'}).join('')||'<tr><td colspan="10" style="color:#64748b;padding:24px">Không có lượt nào</td></tr>'}
$('#newm').onclick=()=>openBook('');$('#mday').onchange=()=>renderManage(true);$('#mall').onchange=()=>renderManage(true);
window.openStack=A=>{const lim=mn(A.time)-60,h2=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0'),td=A.date===S.today;
 MB.innerHTML='<h2>➕ Xếp chồng/Ghép – '+A.room+'</h2><div class="late-box">Khách A: <b>'+esc(A.name)+'</b> đặt <b>'+A.time+'</b> ngày '+fmt(A.date)+'.<br>Khách ghép phải <b>CHECK-OUT chậm nhất '+h2(lim)+'</b> (trước khách A 1 giờ).</div><div class="op-tag">✍️ Nhân viên thao tác: <b>'+esc(S.me.name)+'</b></div><label>Tên khách (không bắt buộc)</label><input id="s_n"><label>Nhân viên booking <small>(bỏ trống = tên đăng nhập)</small></label><input id="s_s" placeholder="'+esc(S.me.name)+'"><label>Số lượng khách *</label><input id="s_g" type="number" min="1" max="50"><label>Giờ check-in'+(td?' (bỏ trống nếu bấm "Check-in ngay")':'')+'</label><input id="s_i" type="time"><label>Giờ check-out *</label><input id="s_o" type="time" value="'+h2(Math.max(0,lim))+'"><label>SĐT</label><input id="s_p"><label>Ghi chú</label><textarea id="s_t" rows="2"></textarea><div class="row">'+(td?'<button class="btn r" id="s_now">⚡ Check-in ngay</button>':'')+'<button class="btn o" id="s_bk">Đặt trước</button><button class="btn w" onclick="closeM()">Đóng</button></div>';
 const v=m=>({type:'stack',on:A.id,mode:m,name:$('#s_n').value,staff:$('#s_s').value,guests:$('#s_g').value,time:$('#s_i').value,out:$('#s_o').value,phone:$('#s_p').value,note:$('#s_t').value});
 $('#s_bk').onclick=()=>go(v('book'));if($('#s_now'))$('#s_now').onclick=()=>go(v('now'));M.hidden=false};
window.openWalk=()=>{const fr=order(S.rooms).filter(r=>freeOn(S.today,r.name));
 MB.innerHTML='<h2>🚶 Khách đến thẳng</h2><div class="hint">Không cần tên/SĐT. Vào phòng ngay và KHÔNG tính vào lịch sử Excel (KPI).</div><div class="op-tag">✍️ Nhân viên thao tác: <b>'+esc(S.me.name)+'</b></div><label>Chọn phòng</label><select id="w_r">'+fr.map(r=>'<option value="'+r.name+'">'+r.name+' ('+r.min+'–'+r.max+' khách)</option>').join('')+'<option value="auto">🎲 Tự chọn (cần nhập số khách)</option></select><label>Số lượng khách (không bắt buộc)</label><input id="w_g" type="number" min="1" max="50"><label>Ghi chú (không bắt buộc)</label><textarea id="w_o" rows="2"></textarea><div class="row"><button class="btn r" id="w_go">⚡ Vào phòng ngay</button><button class="btn w" onclick="closeM()">Đóng</button></div>';
 $('#w_go').onclick=()=>go({type:'add',mode:'walkin',room:$('#w_r').value,guests:$('#w_g').value,note:$('#w_o').value});M.hidden=false};
const TH={dk:'#0f766e',blue:'#0284c7',hd:'#f1f5f9',g:'#10b981',o:'#f59e0b',r:'#ef4444'},THL={dk:'Màu chủ đạo',blue:'Màu tiêu đề bảng',hd:'Màu nền tên phòng',g:'Màu PHÒNG TRỐNG',o:'Màu ĐÃ ĐẶT',r:'Màu CÓ KHÁCH'};
function applyTheme(t){t=t||{};const R=document.documentElement.style;for(const k in TH)R.setProperty('--'+k,/^#[0-9a-f]{6}$/i.test(t[k]||'')?t[k]:TH[k]);R.setProperty('--ch',(t.ch||184)+'px');R.setProperty('--cw',(t.cw||195)+'px');
 const h=$('.brand h1'),ti=t.title||'QUÁN ĂN GIA ĐÌNH VỀ NGUỒN';if(h.textContent!==ti)h.textContent=ti;const src='/logo.png'+(t.logoV?'?v='+t.logoV:'');document.querySelectorAll('.brand img,#login img').forEach(i=>{if(i.getAttribute('src')!==src&&!window.LOGO)i.setAttribute('src',src)})}
function renderMisc(){const a=isAdmin();$('#tabcfg').hidden=!a;const lk=!a&&S.settings.lock==='admin',mt=a&&S.settings.maint;$('#lockbar').hidden=!(lk||mt);$('#lockbar').textContent=lk?'🔒 Admin đang KHÓA thao tác – bạn chỉ xem được.':'🛠 Web đang BẢO TRÌ – nhân viên không đăng nhập được.';if(!window.themePrev)applyTheme(S.settings.theme)}
function renderCfg(){if(!S||!isAdmin())return;const s=S.settings,t=s.theme||{};window.themePrev=false;window.LOGO=undefined;
 $('#cfgx').innerHTML='<div class="box"><h3>🔒 Khóa thao tác · 🛠 Bảo trì · 🚪 Đăng xuất</h3><div class="i" style="line-height:2.4">Quyền thao tác trên phòng: <select id="c_lock" style="width:auto;display:inline-block"><option value="all">Mọi người</option><option value="admin">Chỉ Admin</option></select><br><label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" id="c_mt"> 🛠 Tạm đóng web để bảo trì (chỉ Admin vào được)</label> <input id="c_mm" placeholder="Lời nhắn cho nhân viên" style="width:260px"><br><button class="btn" id="c_s1">💾 Lưu</button> <button class="btn r" id="c_kick">🚪 Buộc đăng xuất tất cả nhân viên</button></div></div>'
 +'<div class="box"><h3>🏠 Phòng: số khách · tắt/bật · khóa</h3><div class="i" style="overflow-x:auto"><table><thead><tr><th>Phòng</th><th>Tối thiểu</th><th>Tối đa</th><th>Tắt (sửa chữa)</th><th>🔒 Chỉ Admin</th></tr></thead><tbody>'+S.rooms.map((r,i)=>'<tr><td><b>'+r.name+'</b></td><td><input type="number" min="1" max="60" id="c_mi'+i+'" value="'+r.min+'"></td><td><input type="number" min="1" max="60" id="c_ma'+i+'" value="'+r.max+'"></td><td><input type="checkbox" id="c_of'+i+'" '+(r.off?'checked':'')+'></td><td><input type="checkbox" id="c_lk'+i+'" '+(r.lock?'checked':'')+'></td></tr>').join('')+'</tbody></table><button class="btn" id="c_s2">💾 Lưu phòng</button></div></div>'
 +'<div class="box"><h3>🎨 Giao diện</h3><div class="i" style="line-height:2.5">Tên hiển thị: <input id="t_ti" value="'+esc(t.title||'')+'" placeholder="QUÁN ĂN GIA ĐÌNH VỀ NGUỒN" style="width:280px"><br>Logo: <input type="file" id="t_lg" accept="image/*" style="padding:5px"><br>'+Object.keys(TH).map(k=>'<label style="display:inline-flex;align-items:center;gap:8px;margin-right:16px">'+THL[k]+' <input type="color" id="t_c_'+k+'" value="'+(t[k]||TH[k])+'"></label>').join('<br>')+'<br>Chiều cao ô phòng: <input type="range" id="t_ch" min="110" max="320" value="'+(t.ch||184)+'" style="vertical-align:middle"> <span id="t_chv">'+(t.ch||184)+'px</span><br>Chiều rộng ô phòng: <input type="range" id="t_cw" min="110" max="300" value="'+(t.cw||195)+'" style="vertical-align:middle"> <span id="t_cwv">'+(t.cw||195)+'px</span><br><button class="btn" id="t_sv">💾 Lưu giao diện</button> <button class="btn w" id="t_rs">↺ Mặc định (cả logo)</button></div></div>';
 $('#c_lock').value=s.lock||'all';$('#c_mt').checked=!!s.maint;$('#c_mm').value=s.maintMsg||'';
 $('#c_s1').onclick=()=>act({type:'settings',lock:$('#c_lock').value,maint:$('#c_mt').checked,maintMsg:$('#c_mm').value},'Đã lưu');
 $('#c_kick').onclick=()=>confirm('Buộc đăng xuất tất cả nhân viên đang mở web?')&&act({type:'kickall'},'Đã đăng xuất tất cả');
 $('#c_s2').onclick=()=>{const rooms={};S.rooms.forEach((r,i)=>rooms[r.name]={min:+$('#c_mi'+i).value,max:+$('#c_ma'+i).value,off:$('#c_of'+i).checked,lock:$('#c_lk'+i).checked});act({type:'settings',rooms},'Đã lưu phòng')};
 const gt=()=>{const o={title:$('#t_ti').value.trim(),ch:+$('#t_ch').value,cw:+$('#t_cw').value};for(const k in TH)o[k]=$('#t_c_'+k).value;return o};
 ['t_ti','t_ch','t_cw',...Object.keys(TH).map(k=>'t_c_'+k)].forEach(id=>$('#'+id).oninput=()=>{window.themePrev=true;$('#t_chv').textContent=$('#t_ch').value+'px';$('#t_cwv').textContent=$('#t_cw').value+'px';applyTheme(gt())});
 $('#t_lg').onchange=e=>{const f=e.target.files[0];if(!f)return;const rd=new FileReader();rd.onload=()=>{window.LOGO=rd.result;document.querySelectorAll('.brand img,#login img').forEach(i=>i.src=rd.result)};rd.readAsDataURL(f)};
 $('#t_sv').onclick=()=>{window.themePrev=false;act({type:'settings',theme:gt(),logo:window.LOGO}).then(()=>window.LOGO=undefined)};
 $('#t_rs').onclick=()=>{window.themePrev=false;window.LOGO='';act({type:'settings',theme:{},logo:''},'Đã về mặc định').then(renderCfg)}}
let seen=new Set();
function renderAlerts(){const ac=S.bookings.filter(b=>ACT.includes(b.status)).length;$('#bdg').textContent=ac;$('#bdg').hidden=!ac;
 $('#alerts').innerHTML=(S.alerts||[]).map(a=>{if(!seen.has(a.key)){seen.add(a.key);beep()}
  let bt='';if(a.kind==='arrive')bt='<button class="btn g" onclick="act({type:\'status\',id:'+a.bid+',status:\'Đang hoạt động\'})">✓ Đã đến</button><button class="btn o" onclick="act({type:\'extend\',id:'+a.bid+'})">+30p</button><button class="btn r" onclick="cancelW('+a.bid+')">Hủy</button>';
  else if(a.kind==='out')bt='<button class="btn r" onclick="act({type:\'status\',id:'+a.bid+',status:\'Hoàn thành\'})">✔ Đã check-out</button>';
  else{if(a.room)bt+='<button class="btn g" onclick="act({type:\'assign\',id:'+a.bid+',room:\''+a.room+'\'})">Xếp '+a.room+'</button>';if(a.due&&!a.timed)bt+='<button class="btn o" onclick="act({type:\'wait_extend\',id:'+a.bid+'})">Chờ thêm 1h</button><button class="btn r" onclick="cancelW('+a.bid+')">Hủy</button>'}
  return'<div class="al'+(a.pri?' pri':'')+'"><span>'+esc(a.text)+'</span>'+bt+'</div>'}).join('');
 if(!S.notes||!S.notes.length)return;const mx=Math.max(...S.notes.map(n=>n.id));if(!localStorage.ln){localStorage.ln=mx;return}
 const ln=+localStorage.ln;if(mx<ln){localStorage.ln=mx;return}
 const nw=(S.notes||[]).filter(n=>n.id>ln);if(!nw.length)return;localStorage.ln=mx;beep();nw.forEach(n=>{const d=document.createElement('div');d.innerHTML='<span>'+esc(n.text)+'</span><b>✕</b>';d.querySelector('b').onclick=()=>d.remove();$('#notes').append(d);setTimeout(()=>d.remove(),5000)})}
async function act(b,msg){try{const r=await api('/api/act',b);toast(msg||(r.room?'Đã xếp '+r.room:'Đã cập nhật'));await load()}catch(e){if(e)toast('⚠ '+e.message)}}
const go=b=>act(b).then(closeM);
async function load(){if(!T)return showLogin();try{S=await api('/api/state');if(!day)day=S.today;render();renderManage();renderAlerts();renderMisc()}catch(e){}}
req('/version',{cache:'no-store'}).then(r=>r.json()).then(v=>{const e=$('#ver');if(v.server!==14||v.page!==14){e.style.color='#dc2626';e.style.fontWeight='bold';e.textContent='⚠ Phiên bản không khớp: trang 14 · máy chủ '+v.server+' · file giao diện '+v.page+'. Hãy kiểm tra lại các file trên GitHub rồi Deploy lại trên Render.'}else e.textContent='Phiên bản 14 · đã cập nhật đầy đủ'}).catch(()=>{const e=$('#ver');e.style.color='#dc2626';e.style.fontWeight='bold';e.textContent='⚠ Máy chủ đang chạy BẢN CŨ: file server.js trên GitHub chưa được cập nhật hoặc Render chưa Deploy bản mới.'});
if('serviceWorker' in navigator){navigator.serviceWorker.register('/sw.js').catch(()=>{})}
load();setInterval(()=>{if(T&&Date.now()-LA>IDLE){closeM();showLogin('Đã tự đăng xuất do không sử dụng quá 20 phút. Vui lòng đăng nhập lại.');return}if(T&&M.hidden)load()},5000);
</script>
</body>
</html>`;

const EMBED = {
  '/index.html': EMBED_HTML,
  '/manifest.json': JSON.stringify({
    name: "Quán Ăn Gia Đình Về Nguồn",
    short_name: "Về Nguồn",
    description: "Hệ thống điều phối phòng VIP & đặt bàn trực tuyến Quán Ăn Gia Đình Về Nguồn",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#f8fafc",
    theme_color: "#0f766e",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" }
    ]
  }, null, 2),
  '/sw.js': `const CACHE_NAME = 've-nguon-pwa-v14';
const ASSETS = ['/', '/index.html', '/manifest.json', '/logo.png', '/icon-192.png'];
self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS).catch(() => {})));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith('/api/') || url.pathname === '/version' || event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request).then(res => {
      if (res && res.status === 200) {
        const clone = res.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
      }
      return res;
    }).catch(() => caches.match(event.request))
  );
});`
};

// ---------- Xử lý HTTP & API ----------
function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 5 * 1024 * 1024) {
        reject(new Error('Dữ liệu gửi lên quá lớn'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); }
      catch (e) { reject(new Error('Dữ liệu JSON không hợp lệ')); }
    });
    req.on('error', reject);
  });
}

function parseCookies(req) {
  const out = {};
  const hdr = req.headers.cookie || '';
  for (const part of hdr.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function getSession(req) {
  const token = req.headers['x-token'] || parseCookies(req).tk || '';
  if (!token || !SESS.has(token)) return null;
  const sess = SESS.get(token);
  if (Date.now() - sess.lastSeen > IDLE_MS) {
    SESS.delete(token);
    return null;
  }
  sess.lastSeen = Date.now();
  return sess;
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

function serveStatic(res, urlPath) {
  const cleanPath = urlPath === '/' ? '/index.html' : urlPath;
  const pubFile = path.join(PUB, cleanPath);
  if (pubFile.startsWith(PUB) && fs.existsSync(pubFile) && fs.statSync(pubFile).isFile()) {
    const ext = path.extname(pubFile).toLowerCase();
    const mime = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.svg': 'image/svg+xml',
      '.ico': 'image/x-icon'
    }[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime });
    fs.createReadStream(pubFile).pipe(res);
    return true;
  }
  if (EMBED[cleanPath]) {
    const mime = cleanPath.endsWith('.json')
      ? 'application/json; charset=utf-8'
      : cleanPath.endsWith('.js')
        ? 'application/javascript; charset=utf-8'
        : 'text/html; charset=utf-8';
    res.writeHead(200, { 'Content-Type': mime });
    res.end(EMBED[cleanPath]);
    return true;
  }
  return false;
}

function handleAct(sess, body) {
  const type = body.type;
  if (type === 'settings') {
    if (sess.role !== 'admin') throw new Error('Chỉ Admin mới được thay đổi cài đặt');
    if (body.hold) db.settings.hold = Math.max(0.25, +body.hold || 1);
    if (body.maxUsers) db.settings.maxUsers = Math.max(1, +body.maxUsers || 10);
    if (body.lock) db.settings.lock = body.lock;
    if ('maint' in body) db.settings.maint = !!body.maint;
    if ('maintMsg' in body) db.settings.maintMsg = String(body.maintMsg || '');
    if (body.theme) db.settings.theme = { ...(db.settings.theme || {}), ...body.theme };
    if (body.rooms) db.settings.rooms = { ...(db.settings.rooms || {}), ...body.rooms };
    if ('logo' in body) {
      try {
        if (!body.logo) {
          const logoPath = path.join(PUB, 'logo.png');
          if (fs.existsSync(logoPath)) fs.unlinkSync(logoPath);
          db.settings.theme.logoV = Date.now();
        } else if (typeof body.logo === 'string' && body.logo.startsWith('data:image/')) {
          fs.mkdirSync(PUB, { recursive: true });
          const base64 = body.logo.split(',')[1] || '';
          fs.writeFileSync(path.join(PUB, 'logo.png'), Buffer.from(base64, 'base64'));
          db.settings.theme.logoV = Date.now();
        }
      } catch (e) { console.error('Lỗi cập nhật logo:', e.message); }
    }
    save();
    return { ok: true };
  }

  if (type === 'kickall') {
    if (sess.role !== 'admin') throw new Error('Chỉ Admin mới có quyền này');
    SESS.clear();
    return { ok: true };
  }

  if (db.settings.lock === 'admin' && sess.role !== 'admin') {
    throw new Error('Admin đang khóa thao tác của nhân viên');
  }

  const operatorName = sess.name;
  const ownerName = (body.staff || '').trim() || operatorName;

  if (type === 'add') {
    const date = validD(body.date) ? body.date : today();
    const guests = Math.max(0, +body.guests || 0);
    const isWait = body.mode === 'wait';
    const isNow = body.mode === 'now';
    const isWalkin = body.mode === 'walkin';

    if (!isWalkin && guests < 1) throw new Error('Vui lòng nhập số lượng khách');

    let roomName = '';
    if (!isWait) {
      if (body.room && body.room !== 'auto') {
        const rObj = rooms().find(r => r.name === body.room);
        if (!rObj || rObj.off) throw new Error('Phòng không khả dụng hoặc đang sửa chữa');
        if (rObj.lock && sess.role !== 'admin') throw new Error('Phòng này chỉ Admin mới được thao tác');
        if (!isFree(date, rObj.name)) throw new Error(`${rObj.name} đã có khách trong ngày ${date}`);
        roomName = rObj.name;
      } else {
        const found = findRoom(date, Math.max(1, guests));
        if (!found) throw new Error('Không tìm thấy phòng trống phù hợp');
        roomName = found.name;
      }
    }

    const timed = isWait ? !!body.time : true;
    const timeStr = validT(body.time) ? body.time : nowHM();
    const status = isWait ? 'Hàng chờ' : (isNow || isWalkin) ? 'Đang hoạt động' : 'Đã đặt';

    const item = {
      id: db.seq++,
      room: roomName,
      date: isWalkin ? today() : date,
      time: timeStr,
      timed,
      status,
      name: (body.name || '').trim(),
      walkin: isWalkin,
      guests,
      ownerName: isWalkin ? operatorName : ownerName,
      operatorName,
      phone: (body.phone || '').trim(),
      note: (body.note || '').trim(),
      cHM: nowHM(),
      extra: 0,
      wExtra: 0
    };
    db.bookings.push(item);
    note(`${operatorName} đã tạo ${status.toLowerCase()} cho "${who(item)}"${roomName ? ' tại ' + roomName : ''} (NV đặt: ${item.ownerName}).`);
    save();
    return { ok: true, id: item.id, room: roomName };
  }

  if (type === 'stack') {
    const host = db.bookings.find(b => b.id === +body.on);
    if (!host) throw new Error('Không tìm thấy booking gốc để ghép');
    const guests = Math.max(1, +body.guests || 0);
    if (!guests) throw new Error('Vui lòng nhập số lượng khách ghép');
    if (!validT(body.out)) throw new Error('Vui lòng nhập giờ check-out hợp lệ');
    const lim = toMin(host.time) - 60;
    if (toMin(body.out) > lim) throw new Error('Giờ check-out khách ghép phải trước khách đặt sau ít nhất 60 phút');

    const timeStr = validT(body.time) ? body.time : nowHM();
    const item = {
      id: db.seq++,
      stack: host.id,
      room: host.room,
      date: host.date,
      time: timeStr,
      out: body.out,
      timed: true,
      status: body.mode === 'now' ? 'Đang hoạt động' : 'Đã đặt',
      name: (body.name || '').trim(),
      walkin: false,
      guests,
      ownerName,
      operatorName,
      phone: (body.phone || '').trim(),
      note: (body.note || '').trim(),
      cHM: nowHM(),
      extra: 0,
      wExtra: 0
    };
    db.bookings.push(item);
    note(`${operatorName} đã xếp ghép khách "${who(item)}" vào ${host.room} (check-out ${item.out}, NV đặt: ${item.ownerName}).`);
    save();
    return { ok: true, id: item.id, room: host.room };
  }

  if (type === 'assign') {
    const b = db.bookings.find(x => x.id === +body.id);
    if (!b) throw new Error('Không tìm thấy lượt đặt');
    let roomName = '';
    if (body.room && body.room !== 'auto') {
      if (!isFree(b.date, body.room, b.id)) throw new Error(`${body.room} hiện không trống`);
      roomName = body.room;
    } else {
      const found = findRoom(b.date, Math.max(1, b.guests), b.id);
      if (!found) throw new Error('Hết phòng trống phù hợp');
      roomName = found.name;
    }
    b.room = roomName;
    b.status = 'Đã đặt';
    b.operatorName = operatorName;
    note(`${operatorName} đã xếp khách "${who(b)}" vào ${roomName} (NV đặt: ${b.ownerName}).`);
    save();
    return { ok: true, room: roomName };
  }

  if (type === 'status') {
    const b = db.bookings.find(x => x.id === +body.id);
    if (!b) throw new Error('Không tìm thấy lượt đặt');
    const nextStatus = body.status;
    if (!['Đã đặt', 'Đang hoạt động', 'Hoàn thành', 'Hủy'].includes(nextStatus)) {
      throw new Error('Trạng thái không hợp lệ');
    }
    b.status = nextStatus;
    b.operatorName = operatorName;
    if (nextStatus === 'Hoàn thành') {
      const seqNo = db.history.filter(h => !h.walkin).length + 1;
      db.history.push({
        n: seqNo,
        room: b.room || '—',
        date: b.date,
        name: b.name,
        staff: b.ownerName,
        operator: operatorName,
        guests: b.guests,
        walkin: !!b.walkin
      });
    }
    note(`${operatorName} cập nhật "${who(b)}" (${b.room || 'Hàng chờ'}) → ${nextStatus} (NV đặt: ${b.ownerName}).`);
    save();
    return { ok: true };
  }

  if (type === 'edit') {
    const b = db.bookings.find(x => x.id === +body.id);
    if (!b) throw new Error('Không tìm thấy lượt đặt');
    if (body.room && body.room !== b.room && ACTIVE.includes(b.status)) {
      if (!isFree(b.date, body.room, b.id)) throw new Error(`${body.room} đã có khách`);
      b.room = body.room;
    }
    if (b.stack && body.out && validT(body.out)) b.out = body.out;
    if ('name' in body) b.name = String(body.name || '').trim();
    if ('staff' in body && String(body.staff || '').trim()) b.ownerName = String(body.staff).trim();
    if ('guests' in body) b.guests = Math.max(0, +body.guests || 0);
    if ('time' in body && validT(body.time)) { b.time = body.time; b.timed = true; }
    if ('phone' in body) b.phone = String(body.phone || '').trim();
    if ('note' in body) b.note = String(body.note || '').trim();
    b.operatorName = operatorName;
    note(`${operatorName} đã chỉnh sửa thông tin "${who(b)}" (NV đặt: ${b.ownerName}).`);
    save();
    return { ok: true };
  }

  if (type === 'extend') {
    const b = db.bookings.find(x => x.id === +body.id);
    if (!b) throw new Error('Không tìm thấy lượt đặt');
    b.extra = (b.extra || 0) + 30;
    b.operatorName = operatorName;
    note(`${operatorName} gia hạn thêm 30 phút cho "${who(b)}" tại ${b.room}.`);
    save();
    return { ok: true };
  }

  if (type === 'wait_extend') {
    const b = db.bookings.find(x => x.id === +body.id);
    if (!b) throw new Error('Không tìm thấy khách chờ');
    b.wExtra = (b.wExtra || 0) + 60;
    b.cHM = nowHM();
    b.operatorName = operatorName;
    note(`${operatorName} gia hạn chờ thêm 1 giờ cho khách "${who(b)}".`);
    save();
    return { ok: true };
  }

  throw new Error('Thao tác không được hỗ trợ');
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    if (pathname === '/version') {
      return sendJson(res, 200, { server: APP_VERSION, page: APP_VERSION });
    }

    if (pathname === '/api/login' && req.method === 'POST') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      const password = String(body.password || '');
      if (!name) return sendJson(res, 400, { error: 'Vui lòng nhập tên nhân viên' });

      let role = null;
      if (password === PASS.admin) role = 'admin';
      else if (password === PASS.staff) role = 'staff';
      else return sendJson(res, 401, { error: 'Mật khẩu không chính xác' });

      if (db.settings.maint && role !== 'admin') {
        return sendJson(res, 403, { error: db.settings.maintMsg || 'Hệ thống đang bảo trì' });
      }

      if (SESS.size >= (db.settings.maxUsers || 10)) {
        return sendJson(res, 429, { error: 'Đã đạt giới hạn số người đăng nhập đồng thời' });
      }

      const token = crypto.randomBytes(24).toString('hex');
      SESS.set(token, { token, name, role, lastSeen: Date.now() });
      return sendJson(res, 200, { token, user: { name, role } });
    }

    if (pathname === '/api/logout' && req.method === 'POST') {
      const token = req.headers['x-token'] || '';
      if (token) SESS.delete(token);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname.startsWith('/api/')) {
      const sess = getSession(req);
      if (!sess) return sendJson(res, 401, { error: 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại' });

      if (pathname === '/api/state' && req.method === 'GET') {
        tick();
        return sendJson(res, 200, {
          today: today(),
          now: nowHM(),
          rooms: rooms(),
          bookings: db.bookings,
          history: db.history,
          notes: db.notes,
          settings: db.settings,
          alerts: alerts(),
          me: { name: sess.name, role: sess.role }
        });
      }

      if (pathname === '/api/act' && req.method === 'POST') {
        const body = await readBody(req);
        const result = handleAct(sess, body);
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/export' && req.method === 'GET') {
        const rows = [
          ['STT', 'Phòng số', 'Ngày tháng năm', 'Tên khách', 'Nhân viên đặt', 'Nhân viên thao tác', 'Số lượng khách'],
          ...db.history.map(h => [
            h.walkin ? '—' : h.n,
            String(h.room || '').replace('PHÒNG ', ''),
            h.date,
            h.walkin ? `${h.name || 'Khách đến thẳng'} (Đến thẳng - không tính KPI)` : (h.name || ''),
            h.staff || '',
            h.operator || h.staff || '',
            h.guests || 0
          ])
        ];
        const xlsxBuf = makeXlsx(rows);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="lich-su-dat-phong.xlsx"'
        });
        return res.end(xlsxBuf);
      }

      return sendJson(res, 404, { error: 'API không tồn tại' });
    }

    if (serveStatic(res, pathname)) return;
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Không tìm thấy tài nguyên');
  } catch (err) {
    console.error('Lỗi máy chủ:', err);
    sendJson(res, 500, { error: err.message || 'Lỗi máy chủ nội bộ' });
  }
});

server.listen(PORT, () => {
  console.log(`Máy chủ Quản lý Phòng & Bàn Về Nguồn v${APP_VERSION} đang chạy tại cổng ${PORT}`);
});