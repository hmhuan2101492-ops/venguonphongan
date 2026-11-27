// Máy chủ đặt phòng v3 – đăng nhập, phân quyền, lịch sử lượt hoàn thành, xuất Excel
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const FILE = path.join(__dirname, 'data.json'), PORT = process.env.PORT || 3000;
const ACTIVE = ['Đã đặt', 'Đang hoạt động'];

// ---- Phòng & giới hạn số khách: 9,15: 40–50 | 10: 10–18 (ưu tiên 15–18) | còn lại 3–12
const ROOMS = [1,2,3,4,5,6,7,9,10,11,12,13,14,15,16,17,18,19].map(n => ({ name: 'PHÒNG ' + n, n, ...(n === 9 || n === 15 ? { min: 40, max: 50 } : n === 10 ? { min: 10, max: 18, pref: 15 } : { min: 3, max: 12 }) }));
const room = name => ROOMS.find(r => r.name === name);
const fits = (r, g) => r && g >= r.min && g <= r.max;

// ---- Tài khoản: USERS="an:matkhau:An;binh:matkhau:Bình;chi:matkhau:Chi;admin:matkhau:Quản lý:admin"
const RAW = process.env.USERS || 'an:an123:An;binh:binh123:Bình;chi:chi123:Chi;admin:admin123:Quản lý:admin';
if (!process.env.USERS) console.warn('⚠ Chưa đặt biến USERS – đang dùng tài khoản mẫu (an/an123, binh/binh123, chi/chi123, admin/admin123). HÃY ĐỔI khi đưa lên mạng!');
const hash = (p, salt) => crypto.scryptSync(p, salt, 32);
const USERS = {};
for (const s of RAW.split(';').map(x => x.trim()).filter(Boolean)) {
  const [u, p, name, role] = s.split(':'); const salt = crypto.randomBytes(8);
  USERS[u.toLowerCase()] = { username: u.toLowerCase(), name: name || u, role: (role === 'admin' || u.toLowerCase() === 'admin') ? 'admin' : 'staff', salt, h: hash(p, salt) };
}

// ---- Dữ liệu (file hoặc Postgres)
let db = { bookings: [], history: [], hseq: 0, nextId: 1, settings: { hold: 2, allowToday: false }, secret: crypto.randomBytes(24).toString('hex') };
let pool = null, queue = Promise.resolve();
const save = () => {
  const snap = JSON.stringify(db);
  if (!pool) { fs.writeFileSync(FILE + '.tmp', snap); fs.renameSync(FILE + '.tmp', FILE); return; }
  queue = queue.then(() => pool.query("insert into kv(k,v) values('db',$1) on conflict (k) do update set v=excluded.v", [snap])).catch(e => console.error('Lỗi lưu DB:', e.message));
};
async function init() {
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 2, idleTimeoutMillis: 10000 });
    pool.on('error', e => console.error('pg:', e.message));
    await pool.query('create table if not exists kv(k text primary key, v jsonb not null)');
    const r = await pool.query("select v from kv where k='db'"); if (r.rows[0]) db = { ...db, ...r.rows[0].v };
  } else if (fs.existsSync(FILE)) db = { ...db, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
  if (!db.history) db.history = []; if (!db.hseq) db.hseq = db.history.length; save();
}

// ---- Phiên đăng nhập (token ký HMAC, không cần lưu)
const sign = s => crypto.createHmac('sha256', process.env.SESSION_SECRET || db.secret).update(s).digest('hex');
const mkToken = u => { const p = u + '|' + (Date.now() + 14 * 864e5); return Buffer.from(p).toString('base64url') + '.' + sign(p); };
function auth(req) {
  const t = (req.headers.authorization || '').replace('Bearer ', ''), [b, sg] = t.split('.'); if (!b || !sg) return null;
  const p = Buffer.from(b, 'base64url').toString(), [u, exp] = p.split('|');
  if (sign(p) !== sg || Date.now() > +exp) return null; return USERS[u] || null;
}
const fails = {};
function login(u, p, ip) {
  const k = ip + '|' + u, f = fails[k] || { n: 0, t: 0 };
  if (f.n >= 5 && Date.now() - f.t < 600000) return { error: 'Sai quá nhiều lần. Thử lại sau 10 phút.' };
  const x = USERS[(u || '').toLowerCase()];
  if (!x || !crypto.timingSafeEqual(hash(String(p || ''), x.salt), x.h)) { fails[k] = { n: f.n + 1, t: Date.now() }; return { error: 'Sai tên đăng nhập hoặc mật khẩu.' }; }
  delete fails[k]; return { token: mkToken(x.username), user: { username: x.username, name: x.name, role: x.role } };
}

// ---- Nghiệp vụ
const p2 = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
const nowHM = () => { const d = new Date(); return p2(d.getHours()) + ':' + p2(d.getMinutes()); };
const isFree = (date, rm, exId) => !db.bookings.some(b => b.id !== exId && b.room === rm && b.date === date && ACTIVE.includes(b.status));
const can = (me, b) => me.role === 'admin' || b.owner === me.username;
const deny = b => ({ error: `🔒 Phòng này do NV ${b.ownerName} đặt. Chỉ NV ${b.ownerName} hoặc Admin mới được thao tác.` });
function suggest(freed) {
  if (!freed.room) return null;
  const c = db.bookings.filter(b => b.status === 'Hàng chờ' && b.date === freed.date && fits(room(freed.room), b.guests)).sort((a, b) => a.id - b.id)[0];
  return c && isFree(freed.date, freed.room, c.id) ? { id: c.id, name: c.name, guests: c.guests, time: c.time, room: freed.room } : null;
}
function act(me, a) {
  const B = db.bookings.find(b => b.id === a.id), admin = me.role === 'admin';
  if (a.type === 'add') {
    const name = (a.name || '').trim(), guests = parseInt(a.guests, 10), mode = a.mode;
    if (!name) return { error: 'Nhập tên khách.' };
    if (!(guests >= 1)) return { error: 'Nhập số lượng khách.' };
    if (!ROOMS.some(r => fits(r, guests))) return { error: `Không có phòng nào nhận ${guests} khách (3–18 khách hoặc 40–50 khách).` };
    const b = { id: 0, name, guests, phone: (a.phone || '').trim(), date: a.date || today(), time: a.time || nowHM(), note: (a.note || '').trim(), room: '', status: 'Hàng chờ', owner: me.username, ownerName: me.name, created: Date.now() };
    if (mode === 'now') { b.date = today(); b.time = nowHM(); }
    else if (!/^\d{2}:\d{2}$/.test(b.time)) return { error: 'Nhập giờ đặt.' };
    if (mode === 'book' && (b.date < today() || (b.date === today() && !db.settings.allowToday))) return { error: 'Ngày đặt phòng phải LỚN HƠN ngày hiện tại. Khách đang có mặt: dùng nút "Có khách".' };
    if (mode === 'wait' && b.date < today()) return { error: 'Ngày không hợp lệ.' };
    if (mode !== 'wait') {
      const r = room(a.room); if (!r) return { error: 'Chọn phòng.' };
      if (!fits(r, guests)) return { error: `${r.name} chỉ nhận ${r.min}–${r.max} khách.` };
      if (!isFree(b.date, r.name)) return { error: `${r.name} đã có khách/đã được đặt trong ngày này.` };
      b.room = r.name; b.status = mode === 'now' ? 'Đang hoạt động' : 'Đã đặt';
    }
    b.id = db.nextId++; db.bookings.push(b);
  } else if (a.type === 'edit') {
    if (!B) return { error: 'Không tìm thấy.' }; if (!can(me, B)) return deny(B);
    const guests = parseInt(a.guests, 10) || B.guests, rn = a.room || B.room, r = room(rn);
    if (B.room && !fits(r, guests)) return { error: `${rn} chỉ nhận ${r.min}–${r.max} khách.` };
    if (B.room && rn !== B.room && !isFree(B.date, rn, B.id)) return { error: rn + ' không còn trống.' };
    Object.assign(B, { name: (a.name || B.name).trim(), guests, phone: (a.phone || '').trim(), time: a.time || B.time, note: (a.note || '').trim(), room: B.room ? rn : '' });
  } else if (a.type === 'status') {
    if (!B) return { error: 'Không tìm thấy.' }; if (!can(me, B)) return deny(B);
    if (a.status === 'Đang hoạt động') { if (B.status !== 'Đã đặt') return { error: 'Chỉ lượt "Đã đặt" mới chuyển sang Có khách.' }; B.status = a.status; }
    else if (a.status === 'Hoàn thành') {
      if (B.status !== 'Đang hoạt động') return { error: 'Chỉ phòng đang "Có khách" mới hoàn thành.' };
      db.history.push({ n: ++db.hseq, room: B.room, date: B.date, staff: B.ownerName, guests: B.guests });
      db.bookings = db.bookings.filter(x => x !== B); save(); return { ok: 1, suggest: suggest(B) };
    } else if (a.status === 'Hủy') { db.bookings = db.bookings.filter(x => x !== B); save(); return { ok: 1, suggest: suggest(B) }; }
    else return { error: 'Trạng thái không hợp lệ.' };
  } else if (a.type === 'assign') {          // xếp khách chờ vào phòng: mọi nhân viên đều được
    if (!B || B.status !== 'Hàng chờ') return { error: 'Lượt này không còn trong hàng chờ.' };
    const r = room(a.room); if (!fits(r, B.guests)) return { error: `${a.room} chỉ nhận ${r ? r.min + '–' + r.max : '?'} khách.` };
    if (!isFree(B.date, r.name, B.id)) return { error: r.name + ' không còn trống.' };
    B.room = r.name; B.status = 'Đã đặt';
  } else if (a.type === 'cleanup') {
    if (!admin) return { error: 'Chỉ Admin được dọn dẹp.' };
    if (a.scope === 'histall') db.history = [];
    else if (a.scope === 'hist30') { const c = new Date(Date.now() - 30 * 864e5), cut = `${c.getFullYear()}-${p2(c.getMonth() + 1)}-${p2(c.getDate())}`; db.history = db.history.filter(h => h.date >= cut); }
    else if (a.scope === 'deep') { db.bookings = []; db.history = []; db.hseq = 0; }
    else return { error: 'Thao tác không hợp lệ.' };
  } else if (a.type === 'settings') {
    if (!admin) return { error: 'Chỉ Admin được đổi cài đặt.' };
    db.settings = { hold: Math.max(0, +a.hold || 2), allowToday: !!a.allowToday };
  } else return { error: 'Thao tác không hợp lệ.' };
  save(); return { ok: 1 };
}
function tick() {
  const now = Date.now(); let ch = false;
  for (const b of db.bookings) if (b.status === 'Đã đặt' && now > new Date(b.date + 'T' + b.time + ':00').getTime() + db.settings.hold * 36e5) { b.status = 'Quá hạn'; ch = true; }
  const cut = new Date(now - 2 * 864e5), cs = `${cut.getFullYear()}-${p2(cut.getMonth() + 1)}-${p2(cut.getDate())}`, n = db.bookings.length;
  db.bookings = db.bookings.filter(b => !((b.status === 'Quá hạn' && b.date < cs) || (b.status === 'Hàng chờ' && b.date < today())));
  if (ch || n !== db.bookings.length) save();
}

// ---- Xuất Excel (.xlsx) tự viết, không cần thư viện
const T = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = ~0; for (const x of b) c = T[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
function zip(files) {
  const parts = [], cd = []; let off = 0;
  for (const [name, data] of files) {
    const nb = Buffer.from(name), crc = crc32(data), lh = Buffer.alloc(30), ch = Buffer.alloc(46);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0x21, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nb.length, 26);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0x21, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
    parts.push(lh, nb, data); cd.push(ch, nb); off += 30 + nb.length + data.length;
  }
  const c = Buffer.concat(cd), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(c.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, c, e]);
}
function xlsx(rows) {
  const esc = s => String(s).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
  const sheet = '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="5" width="22" customWidth="1"/></cols><sheetData>' +
    rows.map((r, i) => `<row r="${i + 1}">` + r.map((v, j) => { const ref = 'ABCDE'[j] + (i + 1); return typeof v === 'number' ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`; }).join('') + '</row>').join('') + '</sheetData></worksheet>';
  const X = '<?xml version="1.0" encoding="UTF-8"?>';
  return zip([
    ['[Content_Types].xml', Buffer.from(X + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>')],
    ['_rels/.rels', Buffer.from(X + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')],
    ['xl/workbook.xml', Buffer.from(X + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Lịch sử" sheetId="1" r:id="rId1"/></sheets></workbook>')],
    ['xl/_rels/workbook.xml.rels', Buffer.from(X + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')],
    ['xl/worksheets/sheet1.xml', Buffer.from(sheet)]]);
}

// ---- HTTP
const MIME = { '.html': 'text/html', '.json': 'application/json', '.js': 'text/javascript', '.png': 'image/png' }, PUB = path.join(__dirname, 'public');
const server = http.createServer((req, res) => {
  const send = (code, type, body, extra) => { res.writeHead(code, { 'Content-Type': type + (/^(image|application\/vnd)/.test(type) ? '' : '; charset=utf-8'), ...extra }); res.end(body); };
  const json = (c, o) => send(c, 'application/json', JSON.stringify(o)), url = req.url.split('?')[0];
  if (url === '/healthz') return send(200, 'text/plain', 'ok');
  if (url.startsWith('/api/')) {
    const body = cb => { let s = ''; req.on('data', c => s += c); req.on('end', () => { try { cb(JSON.parse(s || '{}')); } catch (e) { json(400, { error: 'Dữ liệu lỗi' }); } }); };
    if (url === '/api/login' && req.method === 'POST') return body(a => json(200, login(a.username, a.password, req.socket.remoteAddress)));
    const me = auth(req); if (!me) return json(401, { error: 'Cần đăng nhập', auth: true });
    if (url === '/api/state') { tick(); return json(200, { bookings: db.bookings, history: db.history, settings: db.settings, rooms: ROOMS, today: today(), me: { username: me.username, name: me.name, role: me.role } }); }
    if (url === '/api/export') {
      const rows = [['STT', 'Phòng số', 'Ngày tháng năm', 'Nhân viên đặt', 'Số lượng khách'], ...db.history.map(h => [h.n, h.room.replace('PHÒNG ', ''), h.date.split('-').reverse().join('/'), h.staff, h.guests]), [], ['Tổng số lượt', db.history.length]];
      return send(200, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xlsx(rows), { 'Content-Disposition': 'attachment; filename="lich-su-dat-phong.xlsx"' });
    }
    if (url === '/api/act' && req.method === 'POST') return body(a => json(200, act(me, a)));
    return json(404, {});
  }
  const f = path.join(PUB, url === '/' ? 'index.html' : path.normalize(url));
  if (!f.startsWith(PUB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return send(404, 'text/plain', 'Not found');
  send(200, MIME[path.extname(f)] || 'application/octet-stream', fs.readFileSync(f));
});
init().then(() => {
  setInterval(tick, 60000); tick();
  server.listen(PORT, '0.0.0.0', () => { console.log('\n=== HỆ THỐNG ĐẶT PHÒNG ĐANG CHẠY ===\nhttp://localhost:' + PORT); for (const l of Object.values(os.networkInterfaces()).flat()) if (l.family === 'IPv4' && !l.internal) console.log('Máy khác cùng WiFi: http://' + l.address + ':' + PORT); });
}).catch(e => { console.error('Không khởi động được:', e.message); process.exit(1); });
