// Máy chủ đặt phòng – chỉ dùng Node.js có sẵn, dữ liệu lưu trong data.json
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const FILE = path.join(__dirname, 'data.json'), PORT = process.env.PORT || 3000;
const ROOMS = [1,2,3,4,5,6,7,9,10,11,12,13,14,15,16,17,18,19].map(n => 'PHÒNG ' + n);   // 18 phòng, không có phòng 8
const ACTIVE = ['Đã đặt', 'Đang hoạt động'], DONE = ['Hoàn thành', 'Quá hạn', 'Đã hủy'];
const PASS = process.env.STAFF_PASSWORD || '', ADMIN = process.env.ADMIN_PASSWORD || '';   // để trống = không đặt mật khẩu
let db = { bookings: [], log: [], nextId: 1, settings: { hold: 2, dur: 2, allowToday: false } }, pool = null, queue = Promise.resolve();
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
    const r = await pool.query("select v from kv where k='db'");
    if (r.rows[0]) db = r.rows[0].v;
    console.log('Dữ liệu lưu trên Postgres.');
  } else if (fs.existsSync(FILE)) db = JSON.parse(fs.readFileSync(FILE, 'utf8'));
}
const p2 = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
const nowHM = () => { const d = new Date(); return p2(d.getHours()) + ':' + p2(d.getMinutes()); };
const mins = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const win = b => { const s = mins(b.time); return [s, s + Math.round((+b.dur || db.settings.dur) * 60)]; };
const isFree = (date, s, e, room, exId) => !db.bookings.some(b => b.id !== exId && b.room === room && ACTIVE.includes(b.status)
  && b.date === date && (w => w[0] < e && s < w[1])(win(b)));
const log = (user, action, b, note) => { db.log.unshift({ t: new Date().toISOString(), user, action, id: b && b.id, name: b && b.name, room: b && b.room, note: note || '' }); db.log.length = Math.min(db.log.length, 5000); };

// gợi ý khách chờ (đến trước xếp trước) khi một phòng vừa trống
function suggest(freed) {
  if (!freed.room) return null;
  const [fs_, fe] = win(freed);
  const c = db.bookings.filter(b => b.status === 'Hàng chờ' && b.date === freed.date).sort((a, b) => a.id - b.id).find(b => {
    const [s, e] = win(b); return s < fe && fs_ < e && isFree(b.date, s, e, freed.room, b.id); });
  return c ? { id: c.id, name: c.name, room: freed.room, time: c.time } : null;
}
function act(a) {
  if ((a.type === 'cleanup' || a.type === 'settings') && ADMIN && a.admin !== ADMIN) return { error: 'Cần mật khẩu quản lý.', needAdmin: true };
  const u = a.user || '?', B = db.bookings.find(b => b.id === a.id);
  if (a.type === 'add') {
    if (!a.name || !a.date || !a.time) return { error: 'Nhập đủ tên, ngày và giờ nhận.' };
    if (a.date < today() || (a.date === today() && !db.settings.allowToday)) return { error: 'Ngày nhận phải LỚN HƠN ngày hiện tại. Khách đến thẳng: dùng nút 🚶.' };
    const b = { id: db.nextId++, name: a.name.trim(), phone: a.phone || '', date: a.date, time: a.time, dur: +a.dur || null, note: a.note || '', room: '', status: 'Hàng chờ', created: Date.now() };
    if (a.room) { const [s, e] = win(b); if (!isFree(b.date, s, e, a.room)) return { error: a.room + ' đã có lượt trùng giờ.' }; b.room = a.room; b.status = 'Đã đặt'; }
    db.bookings.push(b); log(u, b.room ? 'Đặt phòng' : 'Vào hàng chờ', b);
  } else if (a.type === 'walkin') {
    const b = { id: db.nextId++, name: (a.name || '').trim() || 'Khách lẻ', phone: '', date: today(), time: nowHM(), dur: null, note: ('Khách đến thẳng. ' + (a.note || '')).trim(), room: a.room || '', status: 'Đang hoạt động', created: Date.now() };
    if (!b.room) b.status = 'Hàng chờ';
    else { const [s, e] = win(b); if (!isFree(b.date, s, e, b.room)) return { error: b.room + ' không còn trống.' }; }
    db.bookings.push(b); log(u, b.room ? 'Khách đến thẳng' : 'Khách đến thẳng → hàng chờ', b);
  } else if (a.type === 'assign' || a.type === 'status') {
    if (!B) return { error: 'Không tìm thấy lượt.' };
    const old = B.status, oldRoom = B.room;
    let room = a.type === 'assign' ? a.room : B.room, st = a.type === 'assign' ? (a.room ? (B.status === 'Đang hoạt động' ? B.status : 'Đã đặt') : 'Hàng chờ') : a.status;
    if (ACTIVE.includes(st)) {
      if (!room) return { error: 'Chọn số phòng trước.' };
      const [s, e] = win(B); if (!isFree(B.date, s, e, room, B.id)) return { error: room + ' không còn trống đúng khung giờ này.' };
    }
    if (st === 'Hàng chờ') room = '';
    B.room = room; B.status = st;
    log(u, a.type === 'assign' ? (room ? 'Chọn phòng' : 'Bỏ phòng') : 'Đổi trạng thái', B, `${old} → ${st}` + (oldRoom !== room ? `; ${oldRoom || '–'} → ${room || '–'}` : ''));
    if (DONE.includes(st) && ACTIVE.includes(old)) return { ok: 1, suggest: suggest(B) };
  } else if (a.type === 'cleanup') {
    if (a.scope === 'done') { const n = db.bookings.filter(b => DONE.includes(b.status)); db.bookings = db.bookings.filter(b => !DONE.includes(b.status)); log(u, 'Dọn dẹp lượt đã xong', null, `Xóa ${n.length}: ` + n.map(b => b.name).join(', ').slice(0, 300)); }
    else if (a.scope === 'alldata') { const n = db.bookings.length; db.bookings = []; log(u, 'Xóa TOÀN BỘ dữ liệu khách', null, `Xóa ${n} lượt`); }
    else if (a.scope === 'log30' || a.scope === 'logall') { const n = db.log.length, cut = Date.now() - 30 * 864e5; db.log = a.scope === 'logall' ? [] : db.log.filter(l => new Date(l.t) >= cut); log(u, 'Dọn dẹp lịch sử', null, `Xóa ${n - db.log.length} dòng`); }
  } else if (a.type === 'settings') { Object.assign(db.settings, { hold: +a.hold || 2, dur: +a.dur || 2, allowToday: !!a.allowToday }); }
  save(); return { ok: 1 };
}
// mỗi phút: quá giờ giữ phòng → "Quá hạn"; khách chờ đã qua giờ → "Quá hạn"
function tick() {
  const now = new Date(); let ch = false;
  for (const b of db.bookings) {
    if (b.status === 'Đã đặt' && now > new Date(b.date + 'T' + b.time + ':00').getTime() + db.settings.hold * 36e5) { b.status = 'Quá hạn'; log('Hệ thống', 'Quá hạn giữ phòng', b, `Quá ${db.settings.hold} giờ sau ${b.time}`); ch = true; }
    else if (b.status === 'Hàng chờ' && (b.date < today() || (b.date === today() && mins(nowHM()) > win(b)[1]))) { b.status = 'Quá hạn'; log('Hệ thống', 'Hàng chờ hết hiệu lực', b); ch = true; }
  }
  if (ch) save();
}

const MIME = { '.html': 'text/html', '.json': 'application/json', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml' };
const PUB = path.join(__dirname, 'public');
const server = http.createServer((req, res) => {
  const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': type + (type.startsWith('image') ? '' : '; charset=utf-8') }); res.end(body); };
  const url = req.url.split('?')[0];
  if (url === '/healthz') return send(200, 'text/plain', 'ok');
  if (url.startsWith('/api/')) {
    if (PASS && req.headers['x-pass'] !== PASS) return send(401, 'application/json', JSON.stringify({ error: 'Sai mật khẩu', auth: true }));
    if (url === '/api/state') { tick(); return send(200, 'application/json', JSON.stringify({ ...db, rooms: ROOMS, today: today() })); }
    if (url === '/api/act' && req.method === 'POST') {
      let s = ''; req.on('data', c => s += c);
      req.on('end', () => { try { const a = JSON.parse(s); a.admin = req.headers['x-admin'] || ''; send(200, 'application/json', JSON.stringify(act(a))); } catch (e) { send(400, 'application/json', JSON.stringify({ error: 'Lỗi: ' + e.message })); } });
      return;
    }
    return send(404, 'application/json', '{}');
  }
  const f = path.join(PUB, url === '/' ? 'index.html' : path.normalize(url));
  if (!f.startsWith(PUB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return send(404, 'text/plain', 'Not found');
  send(200, MIME[path.extname(f)] || 'application/octet-stream', fs.readFileSync(f));
});
init().then(() => {
  setInterval(tick, 60000); tick();
  server.listen(PORT, '0.0.0.0', () => {
    console.log('\n=== HỆ THỐNG ĐẶT PHÒNG ĐANG CHẠY ===\nTrên máy này : http://localhost:' + PORT);
    for (const l of Object.values(os.networkInterfaces()).flat()) if (l.family === 'IPv4' && !l.internal) console.log('Máy khác (cùng WiFi): http://' + l.address + ':' + PORT);
  });
}).catch(e => { console.error('Không khởi động được:', e.message); process.exit(1); });
