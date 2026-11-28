// Máy chủ đặt phòng v3 – đăng nhập, phân quyền, lịch sử lượt hoàn thành, xuất Excel
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const FILE = path.join(__dirname, 'data.json'), PORT = process.env.PORT || 3000;
const ACTIVE = ['Đã đặt', 'Đang hoạt động'];
const APP_VERSION = 5;
// Giao diện thường nằm ở public/. Nếu file index.html mới lỡ nằm ở thư mục gốc hoặc thư mục phong-an/, vẫn chọn bản MỚI NHẤT (theo số phiên bản trong file).
const verOf = f => { try { const m = fs.readFileSync(f, 'utf8').match(/app-version" content="(\d+)/); return m ? +m[1] : 0; } catch (e) { return -1; } };
let PUBDIRS = [path.join(__dirname, 'public'), __dirname, path.join(__dirname, 'phong-an', 'public'), path.join(__dirname, 'phong-an')]
  .filter(d => fs.existsSync(path.join(d, 'index.html'))).sort((a, b) => verOf(path.join(b, 'index.html')) - verOf(path.join(a, 'index.html')));
if (!PUBDIRS.length) PUBDIRS = [path.join(__dirname, 'public')];
const PAGE_VER = verOf(path.join(PUBDIRS[0], 'index.html'));
const ALLOW = new Set(['index.html', 'logo.png', 'manifest.json', 'sw.js', 'icon-192.png', 'icon-512.png', 'icon-maskable.png']);

// ---- Phòng & giới hạn số khách: 9,15 (siêu lớn): 40–50 | 10: 10–18 (ưu tiên 15–18) | còn lại 3–12
const ROOMS = [1,2,3,4,5,6,7,9,10,11,12,13,14,15,16,17,18,19].map(n => ({ name: 'PHÒNG ' + n, n, ...(n === 9 || n === 15 ? { min: 40, max: 50, huge: 1 } : n === 10 ? { min: 10, max: 18, pref: 15 } : { min: 3, max: 12 }) }));
const room = name => ROOMS.find(r => r.name === name);
// ok: phù hợp | warn: ít khách vào phòng lớn (hỏi xác nhận) | manager: phòng 9/15 thiếu khách (liên hệ quản lý) | over: vượt sức chứa
const level = (r, g) => g > r.max ? 'over' : r.huge ? (g >= r.min ? 'ok' : 'manager') : r.n === 10 ? (g >= r.min ? 'ok' : 'warn') : 'ok';
const AUTO = ROOMS.slice().sort((a, b) => a.max - b.max || a.n - b.n);        // phòng nhỏ trước
// ---- Mật khẩu: 1 mật khẩu chung cho nhân viên + 1 mật khẩu quản lý (nhập tên tùy ý)
const STAFF_PW = process.env.STAFF_PASSWORD || 'nhanvien123', ADMIN_PW = process.env.ADMIN_PASSWORD || 'quanly123';
if (!process.env.STAFF_PASSWORD || !process.env.ADMIN_PASSWORD) console.warn('⚠ Chưa đặt STAFF_PASSWORD / ADMIN_PASSWORD – đang dùng mật khẩu mẫu (nhanvien123 / quanly123). HÃY ĐỔI khi đưa lên mạng!');
const dg = x => crypto.createHash('sha256').update(String(x)).digest(), eqPw = (a, b) => crypto.timingSafeEqual(dg(a), dg(b));

// ---- Dữ liệu (file hoặc Postgres)
let db = { bookings: [], history: [], hseq: 0, nextId: 1, notes: [], nseq: 0, settings: { hold: 1, allowToday: false, maxUsers: 10 }, secret: crypto.randomBytes(24).toString('hex') };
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
  db.settings = { hold: 1, allowToday: false, maxUsers: 10, ...db.settings }; if (!db.history) db.history = []; if (!db.notes) db.notes = []; if (!db.nseq) db.nseq = 0; if (!db.hseq) db.hseq = db.history.length; save();
}

// ---- Phiên đăng nhập (token ký HMAC) + giới hạn số người đăng nhập cùng lúc
const sign = x => crypto.createHmac('sha256', process.env.SESSION_SECRET || db.secret).update(x).digest('hex');
const sessions = {}, LIVE_MS = 3 * 60000;
const live = () => { const t = Date.now(); for (const k in sessions) if (t - sessions[k].last > LIVE_MS) delete sessions[k]; return Object.entries(sessions); };
const mkToken = (name, role, sid) => { const p = [name, role, sid, Date.now() + 14 * 864e5].join('|'); return Buffer.from(p).toString('base64url') + '.' + sign(p); };
function auth(req) {
  const t = (req.headers.authorization || '').replace('Bearer ', ''), [b, sg] = t.split('.'); if (!b || !sg) return null;
  const p = Buffer.from(b, 'base64url').toString(), [name, role, sid, exp] = p.split('|');
  if (sign(p) !== sg || Date.now() > +exp) return null;
  let x = sessions[sid];
  if (!x) { if (role !== 'admin' && live().length >= db.settings.maxUsers) return { full: true }; x = sessions[sid] = { name, role }; }
  x.last = Date.now(); return { name, role, sid };
}
const fails = {};
function login(a, ip) {
  const name = String(a.name || '').replace(/[|]/g, '').trim().replace(/\s+/g, ' ').slice(0, 40);
  if (name.length < 2) return { error: 'Nhập họ tên của bạn.' };
  const f = fails[ip] || { n: 0, t: 0 };
  if (f.n >= 8 && Date.now() - f.t < 600000) return { error: 'Sai quá nhiều lần. Thử lại sau 10 phút.' };
  const role = eqPw(a.password || '', ADMIN_PW) ? 'admin' : eqPw(a.password || '', STAFF_PW) ? 'staff' : null;
  if (!role) { fails[ip] = { n: f.n + 1, t: Date.now() }; return { error: 'Sai mật khẩu.' }; }
  delete fails[ip];
  for (const [k, v] of live()) if (v.name.toLowerCase() === name.toLowerCase()) delete sessions[k];      // 1 tên = 1 phiên
  if (role !== 'admin' && live().length >= db.settings.maxUsers) return { error: `Đã có ${live().length}/${db.settings.maxUsers} người đang đăng nhập. Hãy chờ hoặc báo quản lý.` };
  const sid = crypto.randomBytes(6).toString('hex'); sessions[sid] = { name, role, last: Date.now() };
  return { token: mkToken(name, role, sid), user: { name, role } };
}

// ---- Nghiệp vụ
const p2 = n => String(n).padStart(2, '0'), ds = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const today = () => ds(new Date()), nowHM = () => { const d = new Date(); return p2(d.getHours()) + ':' + p2(d.getMinutes()); };
const dmy = d => d.split('-').reverse().join('/');
const isFree = (date, rm, exId) => !db.bookings.some(b => b.id !== exId && b.room === rm && b.date === date && ACTIVE.includes(b.status));
const note = text => { db.notes.push({ id: ++db.nseq, t: Date.now(), text }); if (db.notes.length > 30) db.notes.shift(); };
function suggest(freed) {
  if (!freed.room) return null;
  const c = db.bookings.filter(b => b.status === 'Hàng chờ' && b.date === freed.date && level(room(freed.room), b.guests) === 'ok').sort((a, b) => a.id - b.id)[0];
  return c && isFree(freed.date, freed.room, c.id) ? { id: c.id, name: c.name, guests: c.guests, time: c.time, room: freed.room } : null;
}
// chọn phòng: 'auto' = phòng trống phù hợp nhỏ nhất; hoặc theo yêu cầu (có cảnh báo nếu số khách không đảm bảo)
function pickRoom(me, date, g, want, force, exId) {
  if (!want || want === 'auto') {
    const r = AUTO.find(x => level(x, g) === 'ok' && isFree(date, x.name, exId));
    return r ? { r } : { error: `Không còn phòng trống phù hợp cho ${g} khách ngày ${dmy(date)}. Hãy cho khách vào HÀNG CHỜ${g > 18 && g < 40 ? ' hoặc liên hệ quản lý (19–39 khách)' : ''}.` };
  }
  const r = room(want); if (!r) return { error: 'Chọn phòng.' };
  const lv = level(r, g);
  if (lv === 'over') return { error: `${r.name} chỉ chứa tối đa ${r.max} khách (đang đặt ${g}).` };
  if (lv === 'manager' && me.role !== 'admin') return { error: `📞 ${r.name} là phòng SIÊU LỚN (${r.min}–${r.max} khách), số lượng ${g} khách không đảm bảo.\nVui lòng LIÊN HỆ QUẢN LÝ để được duyệt.` };
  if (!isFree(date, r.name, exId)) return { error: `${r.name} đã có khách/đã được đặt trong ngày ${dmy(date)}.` };
  if ((lv === 'warn' || lv === 'manager') && !force) return { warn: `⚠ Số lượng khách (${g}) không đảm bảo cho ${r.name} (${r.min}–${r.max} khách).\nBạn có muốn tiếp tục?` };
  return { r };
}
function act(me, a) {
  const B = db.bookings.find(b => b.id === a.id), admin = me.role === 'admin';
  if (a.type === 'add') {
    const name = (a.name || '').trim(), guests = parseInt(a.guests, 10), mode = a.mode;
    if (!name) return { error: 'Nhập tên khách.' };
    if (!(guests >= 1)) return { error: 'Nhập số lượng khách.' };
    if (guests > 50) return { error: 'Tối đa 50 khách (phòng lớn nhất).' };
    const b = { id: 0, name, guests, phone: (a.phone || '').trim(), date: a.date || today(), time: a.time || nowHM(), note: (a.note || '').trim(), room: '', status: 'Hàng chờ', ownerName: me.name, created: Date.now() };
    if (mode === 'now') { b.date = today(); b.time = nowHM(); }
    else if (!/^\d{2}:\d{2}$/.test(b.time)) return { error: 'Nhập giờ đặt.' };
    if (mode === 'book') {
      if (b.date < today()) return { error: 'Ngày đặt phòng đã qua.' };
      if (b.date === today() && b.time <= nowHM()) return { error: `Đặt trong hôm nay thì GIỜ ĐẶT phải lớn hơn giờ hiện tại (${nowHM()}).\nKhách đến ngay: dùng nút "Xếp ngay".` };
    }
    if (mode === 'wait' && b.date < today()) return { error: 'Ngày không hợp lệ.' };
    if (mode !== 'wait') {
      const p = pickRoom(me, b.date, guests, a.room, a.force); if (!p.r) return p;
      b.room = p.r.name; b.status = mode === 'now' ? 'Đang hoạt động' : 'Đã đặt';
    }
    b.id = db.nextId++; db.bookings.push(b); save(); return { ok: 1, room: b.room };
  } else if (a.type === 'edit') {
    if (!B) return { error: 'Không tìm thấy.' };
    const guests = parseInt(a.guests, 10) || B.guests; let rn = B.room;
    if (B.room && (a.room !== B.room || guests !== B.guests)) { const p = pickRoom(me, B.date, guests, a.room || B.room, a.force, B.id); if (!p.r) return p; rn = p.r.name; }
    if (a.time && a.time !== B.time && B.status === 'Đã đặt' && B.date === today() && a.time <= nowHM()) return { error: `Giờ đặt mới phải lớn hơn giờ hiện tại (${nowHM()}).` };
    Object.assign(B, { name: (a.name || B.name).trim(), guests, phone: (a.phone || '').trim(), time: a.time || B.time, note: (a.note || '').trim(), room: rn });
  } else if (a.type === 'status') {
    if (!B) return { error: 'Không tìm thấy.' };
    if (a.status === 'Đang hoạt động') { if (B.status !== 'Đã đặt') return { error: 'Chỉ lượt "Đã đặt" mới chuyển sang Có khách.' }; B.status = a.status; }
    else if (a.status === 'Hoàn thành') {
      if (B.status !== 'Đang hoạt động') return { error: 'Chỉ phòng đang "Có khách" mới hoàn thành.' };
      db.history.push({ n: ++db.hseq, room: B.room, date: B.date, staff: B.ownerName, guests: B.guests });
      db.bookings = db.bookings.filter(x => x !== B); save(); return { ok: 1, suggest: suggest(B) };
    } else if (a.status === 'Hủy') { db.bookings = db.bookings.filter(x => x !== B); save(); return { ok: 1, suggest: suggest(B) }; }
    else return { error: 'Trạng thái không hợp lệ.' };
  } else if (a.type === 'assign') {          // xếp khách chờ vào phòng
    if (!B || B.status !== 'Hàng chờ') return { error: 'Lượt này không còn trong hàng chờ.' };
    const p = pickRoom(me, B.date, B.guests, a.room, a.force, B.id); if (!p.r) return p;
    B.room = p.r.name; B.status = 'Đã đặt';
  } else if (a.type === 'cleanup') {
    if (!admin) return { error: 'Chỉ Admin được dọn dẹp.' };
    if (a.scope === 'histall') db.history = [];
    else if (a.scope === 'hist30') { const cut = ds(new Date(Date.now() - 30 * 864e5)); db.history = db.history.filter(h => h.date >= cut); }
    else if (a.scope === 'deep') { db.bookings = []; db.history = []; db.hseq = 0; db.notes = []; }
    else return { error: 'Thao tác không hợp lệ.' };
  } else if (a.type === 'settings') {
    if (!admin) return { error: 'Chỉ Admin được đổi cài đặt.' };
    db.settings = { hold: Math.min(12, Math.max(0.25, +a.hold || 1)), maxUsers: Math.min(50, Math.max(1, parseInt(a.maxUsers, 10) || 10)) };
  } else return { error: 'Thao tác không hợp lệ.' };
  save(); return { ok: 1 };
}
// khách đặt không đến trong vòng "hold" giờ sau giờ hẹn → hủy phòng + gửi thông báo cho mọi máy
function tick() {
  const now = Date.now(); let ch = false;
  for (const b of db.bookings) if (b.status === 'Đã đặt' && now > new Date(b.date + 'T' + b.time + ':00').getTime() + db.settings.hold * 36e5) {
    b.status = 'Quá hạn'; ch = true;
    note(`❌ ${b.room} đã bị HỦY do khách không đến: "${b.name}" (${b.guests} khách, hẹn ${b.time} ngày ${dmy(b.date)}, quá ${db.settings.hold} giờ). NV đặt: ${b.ownerName}.`);
  }
  const cs = ds(new Date(now - 2 * 864e5)), n = db.bookings.length;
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
const MIME = { '.html': 'text/html', '.json': 'application/json', '.js': 'text/javascript', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const send = (code, type, body, extra) => { res.writeHead(code, { 'Content-Type': type + (/^(image|application\/vnd)/.test(type) ? '' : '; charset=utf-8'), ...extra }); res.end(body); };
  const json = (c, o) => send(c, 'application/json', JSON.stringify(o)), url = req.url.split('?')[0];
  if (url === '/healthz') return send(200, 'text/plain', 'ok');
  if (url === '/version') return json(200, { server: APP_VERSION, page: PAGE_VER, ok: APP_VERSION === PAGE_VER, pageFolder: path.relative(__dirname, PUBDIRS[0]) || '(thư mục gốc)', started: new Date(Date.now() - process.uptime() * 1000).toISOString() });
  if (url.startsWith('/api/')) {
    const body = cb => { let s = ''; req.on('data', c => s += c); req.on('end', () => { try { cb(JSON.parse(s || '{}')); } catch (e) { json(400, { error: 'Dữ liệu lỗi' }); } }); };
    if (url === '/api/login' && req.method === 'POST') return body(a => json(200, login(a, req.headers['x-forwarded-for'] || req.socket.remoteAddress)));
    const me = auth(req); if (!me) return json(401, { error: 'Cần đăng nhập', auth: true });
    if (me.full) return json(401, { error: 'Đã đủ số người đăng nhập tối đa. Hãy thử lại sau.', auth: true });
    if (url === '/api/logout') { delete sessions[me.sid]; return json(200, { ok: 1 }); }
    if (url === '/api/state') { tick(); return json(200, { bookings: db.bookings, history: db.history, settings: db.settings, notes: db.notes, rooms: ROOMS, today: today(), now: nowHM(), me: { name: me.name, role: me.role }, ...(me.role === 'admin' ? { online: live().map(([, v]) => ({ name: v.name, role: v.role })) } : {}) }); }
    if (url === '/api/export') {
      const rows = [['STT', 'Phòng số', 'Ngày tháng năm', 'Nhân viên đặt', 'Số lượng khách'], ...db.history.map(h => [h.n, h.room.replace('PHÒNG ', ''), h.date.split('-').reverse().join('/'), h.staff, h.guests]), [], ['Tổng số lượt', db.history.length]];
      return send(200, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xlsx(rows), { 'Content-Disposition': 'attachment; filename="lich-su-dat-phong.xlsx"' });
    }
    if (url === '/api/act' && req.method === 'POST') return body(a => json(200, act(me, a)));
    return json(404, {});
  }
  const name = url === '/' ? 'index.html' : url.slice(1), f = ALLOW.has(name) && PUBDIRS.map(d => path.join(d, name)).find(p => fs.existsSync(p));
  if (!f) return send(404, 'text/plain', 'Not found');
  send(200, MIME[path.extname(f)] || 'application/octet-stream', fs.readFileSync(f), { 'Cache-Control': name.endsWith('.png') ? 'public, max-age=86400' : 'no-store' });
});
init().then(() => {
  console.log(`Phiên bản máy chủ ${APP_VERSION} · giao diện v${PAGE_VER} lấy từ: ${path.relative(__dirname, PUBDIRS[0]) || '(thư mục gốc)'}`);
  setInterval(tick, 60000); tick();
  server.listen(PORT, '0.0.0.0', () => { console.log('\n=== HỆ THỐNG ĐẶT PHÒNG ĐANG CHẠY ===\nhttp://localhost:' + PORT); for (const l of Object.values(os.networkInterfaces()).flat()) if (l.family === 'IPv4' && !l.internal) console.log('Máy khác cùng WiFi: http://' + l.address + ':' + PORT); });
}).catch(e => { console.error('Không khởi động được:', e.message); process.exit(1); });
