// Máy chủ Quản lý Phòng & Bàn Về Nguồn v14
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const APP_VERSION = 14;
const PORT = Number(process.env.PORT) || 10000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'quanly123';
const PUB = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const IDLE_MS = 20 * 60 * 1000;

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function getTodayStr(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function getNowHM() {
  const d = new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function toMinutes(hm) {
  const [h, m] = String(hm || '00:00').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

function toHM(mins) {
  const norm = ((Math.round(mins) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(norm / 60))}:${pad2(norm % 60)}`;
}

function buildDefaultRooms() {
  return Array.from({ length: 19 }, (_, idx) => {
    const n = idx + 1;
    return {
      name: `PHÒNG ${n}`,
      n,
      min: 3,
      max: n >= 16 ? 20 : 10,
      pref: n >= 16 ? 12 : 0,
      off: false,
      lock: false
    };
  });
}

function createInitialState() {
  const today = getTodayStr(0);
  const now = getNowHM();
  return {
    nextId: 1,
    nextHistoryN: 1,
    rooms: buildDefaultRooms(),
    bookings: [],
    history: [],
    notes: [
      {
        id: 1,
        t: Date.now(),
        text: `Hệ thống Quản lý Phòng & Bàn Về Nguồn v${APP_VERSION} đã sẵn sàng`
      }
    ],
    settings: {
      hold: 1,
      maxUsers: 15,
      lock: 'all',
      maint: false,
      maintMsg: 'Hệ thống đang bảo trì, vui lòng quay lại sau.',
      theme: {}
    },
    updatedAt: Date.now(),
    nowDate: today,
    nowHM: now
  };
}

let state = createInitialState();

function saveState() {
  try {
    const payload = {
      nextId: state.nextId,
      nextHistoryN: state.nextHistoryN,
      rooms: state.rooms,
      bookings: state.bookings,
      history: state.history,
      notes: state.notes,
      settings: state.settings
    };
    fs.writeFileSync(STATE_FILE, JSON.stringify(payload, null, 2), 'utf8');
  } catch (err) {
    console.error('Lỗi lưu trạng thái:', err.message);
  }
}

function loadState() {
  try {
    if (!fs.existsSync(STATE_FILE)) {
      saveState();
      return;
    }
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    const base = createInitialState();
    state = {
      ...base,
      nextId: Number(raw.nextId) || 1,
      nextHistoryN: Number(raw.nextHistoryN) || 1,
      rooms: Array.isArray(raw.rooms) && raw.rooms.length ? raw.rooms : base.rooms,
      bookings: Array.isArray(raw.bookings) ? raw.bookings : [],
      history: Array.isArray(raw.history) ? raw.history : [],
      notes: Array.isArray(raw.notes) ? raw.notes : base.notes,
      settings: {
        ...base.settings,
        ...(raw.settings || {}),
        theme: {
          ...base.settings.theme,
          ...((raw.settings && raw.settings.theme) || {})
        }
      }
    };
  } catch (err) {
    console.error('Lỗi đọc trạng thái, dùng mặc định:', err.message);
    state = createInitialState();
  }
}

loadState();

// Quản lý phiên đăng nhập theo token
const sessions = new Map();

function purgeExpiredSessions() {
  const now = Date.now();
  for (const [token, sess] of sessions.entries()) {
    if (now - sess.lastSeen > IDLE_MS) {
      sessions.delete(token);
    }
  }
}

function getSessionFromReq(req) {
  purgeExpiredSessions();
  const authHeader = req.headers['authorization'] || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return null;
  const sess = sessions.get(token);
  if (!sess) return null;
  sess.lastSeen = Date.now();
  return { token, ...sess };
}

function pushNote(text) {
  const maxId = state.notes.reduce((m, item) => Math.max(m, Number(item.id) || 0), 0);
  state.notes.push({
    id: maxId + 1,
    t: Date.now(),
    text
  });
  if (state.notes.length > 80) {
    state.notes = state.notes.slice(-80);
  }
}

function archiveCompletedBooking(b) {
  const exists = state.history.some(h => h.sourceId === b.id);
  if (exists) return;
  const isWalkin = Boolean(b.walkin);
  const n = isWalkin ? null : state.nextHistoryN++;
  state.history.push({
    sourceId: b.id,
    n,
    room: b.room || '',
    date: b.date,
    name: b.name || '',
    staff: b.ownerName || b.operatorName || 'Nhân viên',
    operator: b.operatorName || b.ownerName || 'Nhân viên',
    guests: Number(b.guests) || 0,
    walkin: isWalkin
  });
}

function runTick() {
  const today = getTodayStr(0);
  const nowHM = getNowHM();
  const nowMins = toMinutes(nowHM);
  let changed = false;

  for (const b of state.bookings) {
    // Khách chờ không hẹn giờ tự hủy sau 60 phút
    if (b.status === 'Hàng chờ' && !b.timed && b.date === today) {
      const createdMins = toMinutes(b.cHM || b.time || nowHM);
      if (nowMins - createdMins >= 60) {
        b.status = 'Hủy';
        b.operatorName = b.operatorName || 'Hệ thống';
        pushNote(`⌛ Khách chờ ${b.name || 'không tên'} tự hủy sau 60 phút không hẹn giờ.`);
        changed = true;
      }
    }

    // Đặt trước quá hạn nếu quá thời gian giữ bàn
    if (b.status === 'Đã đặt' && b.date === today && b.time) {
      const holdMins = (Number(state.settings.hold) || 1) * 60 + (Number(b.extra) || 0);
      if (nowMins - toMinutes(b.time) > holdMins) {
        b.status = 'Quá hạn';
        b.operatorName = b.operatorName || 'Hệ thống';
        pushNote(`⚠️ Lượt đặt ${b.room || ''} (${b.name || 'khách lẻ'}) lúc ${b.time} chuyển sang Quá hạn.`);
        changed = true;
      }
    }
  }

  if (changed) {
    state.updatedAt = Date.now();
    saveState();
  }
}

setInterval(runTick, 15000);

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error('Dữ liệu gửi lên quá lớn'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error('JSON không hợp lệ'));
      }
    });
    req.on('error', err => reject(err));
  });
}

function findFreeRoom(dateStr, guests, excludeId = null, preferredRoom = '') {
  const activeStatuses = ['Đã đặt', 'Đang hoạt động'];
  const busyRooms = new Set(
    state.bookings
      .filter(b => b.id !== excludeId && !b.stack && b.date === dateStr && activeStatuses.includes(b.status) && b.room)
      .map(b => b.room)
  );

  const available = state.rooms.filter(r => !r.off && !busyRooms.has(r.name));
  if (!available.length) return null;

  if (preferredRoom && preferredRoom !== 'auto') {
    const exact = available.find(r => r.name === preferredRoom);
    if (exact) return exact;
  }

  const g = Number(guests) || 0;
  const sorted = [...available].sort((a, b) => {
    const aFit = g > 0 ? (g >= a.min && g <= a.max ? 0 : g < a.min ? 1 : 2) : 0;
    const bFit = g > 0 ? (g >= b.min && g <= b.max ? 0 : g < b.min ? 1 : 2) : 0;
    if (aFit !== bFit) return aFit - bFit;
    return a.max - b.max || a.n - b.n;
  });
  return sorted[0] || null;
}

function canOperate(sess, roomName = '') {
  if (!sess) return { ok: false, error: 'Chưa đăng nhập' };
  if (sess.role === 'admin') return { ok: true };
  if (state.settings.lock === 'admin') {
    return { ok: false, error: 'Admin đang khóa thao tác của nhân viên.' };
  }
  if (roomName) {
    const room = state.rooms.find(r => r.name === roomName);
    if (room && room.lock) {
      return { ok: false, error: `${roomName} đang khóa chỉ dành cho Admin.` };
    }
  }
  return { ok: true };
}

function handleAct(sess, body) {
  const type = body.type;
  const operatorName = sess.name;
  const today = getTodayStr(0);
  const nowHM = getNowHM();

  if (type === 'add') {
    const mode = body.mode || 'book';
    const targetDate = body.date || today;
    const guests = Math.max(0, Number(body.guests) || 0);
    const ownerName = (body.staff || '').trim() || operatorName;
    const name = (body.name || '').trim();
    const phone = (body.phone || '').trim();
    const note = (body.note || '').trim();

    if (mode === 'wait') {
      const perm = canOperate(sess);
      if (!perm.ok) return { status: 403, data: { error: perm.error } };
      const timed = Boolean(body.time);
      const time = timed ? body.time : nowHM;
      const item = {
        id: state.nextId++,
        room: '',
        date: targetDate,
        time,
        timed,
        cHM: nowHM,
        status: 'Hàng chờ',
        name,
        walkin: false,
        guests,
        ownerName,
        operatorName,
        phone,
        note,
        extra: 0
      };
      state.bookings.push(item);
      pushNote(`⏳ ${operatorName} thêm khách chờ ${name || 'không tên'} (NV đặt: ${ownerName}).`);
      state.updatedAt = Date.now();
      saveState();
      return { status: 200, data: { ok: true, id: item.id } };
    }

    let roomName = body.room || 'auto';
    if (roomName === 'auto') {
      const picked = findFreeRoom(targetDate, guests, null, 'auto');
      if (!picked) {
        return { status: 400, data: { error: 'Hiện không còn phòng trống phù hợp.' } };
      }
      roomName = picked.name;
    }

    const perm = canOperate(sess, roomName);
    if (!perm.ok) return { status: 403, data: { error: perm.error } };

    const roomObj = state.rooms.find(r => r.name === roomName);
    if (!roomObj || roomObj.off) {
      return { status: 400, data: { error: 'Phòng không tồn tại hoặc đang sửa chữa.' } };
    }

    const conflict = state.bookings.some(
      b => !b.stack && b.room === roomName && b.date === targetDate && ['Đã đặt', 'Đang hoạt động'].includes(b.status)
    );
    if (conflict) {
      return { status: 409, data: { error: `${roomName} đã có lịch trong ngày ${targetDate}.` } };
    }

    const isWalkin = mode === 'walkin';
    const status = isWalkin || mode === 'now' ? 'Đang hoạt động' : 'Đã đặt';
    const time = body.time || nowHM;

    const item = {
      id: state.nextId++,
      room: roomName,
      date: targetDate,
      time,
      timed: Boolean(body.time),
      cHM: nowHM,
      status,
      name,
      walkin: isWalkin,
      guests,
      ownerName: isWalkin ? operatorName : ownerName,
      operatorName,
      phone,
      note,
      extra: 0
    };

    state.bookings.push(item);
    pushNote(
      `${isWalkin ? '🚶' : '📌'} ${operatorName} ${isWalkin ? 'nhận khách thẳng' : 'đặt'} ${roomName} (NV đặt: ${item.ownerName}).`
    );
    state.updatedAt = Date.now();
    saveState();
    return { status: 200, data: { ok: true, id: item.id, room: roomName } };
  }

  if (type === 'stack') {
    const parent = state.bookings.find(b => b.id === Number(body.on));
    if (!parent) {
      return { status: 404, data: { error: 'Không tìm thấy lịch gốc để xếp chồng/ghép.' } };
    }
    const perm = canOperate(sess, parent.room);
    if (!perm.ok) return { status: 403, data: { error: perm.error } };

    const limitMins = toMinutes(parent.time) - 60;
    const outHM = body.out || toHM(Math.max(0, limitMins));
    if (toMinutes(outHM) > limitMins) {
      return { status: 400, data: { error: `Giờ check-out khách ghép phải trước ${toHM(limitMins)} (trước khách chính 1 giờ).` } };
    }

    const ownerName = (body.staff || '').trim() || operatorName;
    const status = body.mode === 'now' ? 'Đang hoạt động' : 'Đã đặt';
    const item = {
      id: state.nextId++,
      room: parent.room,
      date: parent.date,
      time: body.time || nowHM,
      out: outHM,
      timed: true,
      cHM: nowHM,
      stack: parent.id,
      status,
      name: (body.name || '').trim(),
      walkin: false,
      guests: Math.max(1, Number(body.guests) || 1),
      ownerName,
      operatorName,
      phone: (body.phone || '').trim(),
      note: (body.note || '').trim(),
      extra: 0
    };
    state.bookings.push(item);
    pushNote(`➕ ${operatorName} xếp ca ghép tại ${parent.room} (NV đặt: ${ownerName}).`);
    state.updatedAt = Date.now();
    saveState();
    return { status: 200, data: { ok: true, id: item.id } };
  }

  if (type === 'assign') {
    const b = state.bookings.find(x => x.id === Number(body.id));
    if (!b) return { status: 404, data: { error: 'Không tìm thấy khách chờ.' } };

    let roomName = body.room || 'auto';
    if (roomName === 'auto') {
      const picked = findFreeRoom(b.date, b.guests, b.id, 'auto');
      if (!picked) {
        return { status: 400, data: { error: 'Hiện hết phòng trống để xếp.' } };
      }
      roomName = picked.name;
    }

    const perm = canOperate(sess, roomName);
    if (!perm.ok) return { status: 403, data: { error: perm.error } };

    const conflict = state.bookings.some(
      x => x.id !== b.id && !x.stack && x.room === roomName && x.date === b.date && ['Đã đặt', 'Đang hoạt động'].includes(x.status)
    );
    if (conflict) {
      return { status: 409, data: { error: `${roomName} đã có khách/đặt trước.` } };
    }

    b.room = roomName;
    b.status = 'Đã đặt';
    b.time = nowHM;
    b.operatorName = operatorName;
    if (!b.ownerName) b.ownerName = operatorName;

    pushNote(`✅ ${operatorName} xếp khách chờ ${b.name || 'không tên'} vào ${roomName} (NV đặt: ${b.ownerName}).`);
    state.updatedAt = Date.now();
    saveState();
    return { status: 200, data: { ok: true, room: roomName } };
  }

  if (type === 'status') {
    const b = state.bookings.find(x => x.id === Number(body.id));
    if (!b) return { status: 404, data: { error: 'Không tìm thấy lượt đặt.' } };
    const perm = canOperate(sess, b.room);
    if (!perm.ok) return { status: 403, data: { error: perm.error } };

    const nextStatus = body.status;
    b.status = nextStatus;
    b.operatorName = operatorName;

    if (nextStatus === 'Đang hoạt động') {
      b.time = nowHM;
      pushNote(`🍽️ ${operatorName} nhận khách vào ${b.room || 'phòng'} (${b.name || 'khách lẻ'}, NV đặt: ${b.ownerName}).`);
    } else if (nextStatus === 'Hoàn thành') {
      archiveCompletedBooking(b);
      pushNote(`🏁 ${operatorName} hoàn tất lượt tại ${b.room || 'phòng'} (${b.name || 'khách lẻ'}).`);
    } else if (nextStatus === 'Hủy') {
      pushNote(`❌ ${operatorName} hủy lượt ${b.room || 'chờ'} (${b.name || 'khách lẻ'}, NV đặt: ${b.ownerName}).`);
    }

    state.updatedAt = Date.now();
    saveState();
    return { status: 200, data: { ok: true } };
  }

  if (type === 'extend') {
    const b = state.bookings.find(x => x.id === Number(body.id));
    if (!b) return { status: 404, data: { error: 'Không tìm thấy lượt đặt.' } };
    const perm = canOperate(sess, b.room);
    if (!perm.ok) return { status: 403, data: { error: perm.error } };

    b.extra = (Number(b.extra) || 0) + 30;
    b.operatorName = operatorName;
    pushNote(`⏳ ${operatorName} gia hạn thêm 30 phút cho ${b.room} (${b.name || 'khách lẻ'}).`);
    state.updatedAt = Date.now();
    saveState();
    return { status: 200, data: { ok: true } };
  }

  if (type === 'edit') {
    const b = state.bookings.find(x => x.id === Number(body.id));
    if (!b) return { status: 404, data: { error: 'Không tìm thấy lượt đặt để sửa.' } };
    const perm = canOperate(sess, b.room);
    if (!perm.ok) return { status: 403, data: { error: perm.error } };

    if (body.room && body.room !== b.room) {
      const destPerm = canOperate(sess, body.room);
      if (!destPerm.ok) return { status: 403, data: { error: destPerm.error } };
      const occupied = state.bookings.some(
        x => x.id !== b.id && !x.stack && x.room === body.room && x.date === b.date && ['Đã đặt', 'Đang hoạt động'].includes(x.status)
      );
      if (occupied) {
        return { status: 409, data: { error: `${body.room} đang có khách hoặc lịch đặt khác.` } };
      }
      b.room = body.room;
    }

    b.name = (body.name ?? b.name ?? '').trim();
    if ((body.staff || '').trim()) {
      b.ownerName = body.staff.trim();
    }
    b.operatorName = operatorName;
    if (body.guests !== undefined && body.guests !== '') {
      b.guests = Math.max(0, Number(body.guests) || 0);
    }
    if (body.time) b.time = body.time;
    if (body.out) b.out = body.out;
    b.phone = (body.phone ?? b.phone ?? '').trim();
    b.note = (body.note ?? b.note ?? '').trim();

    pushNote(`✏️ ${operatorName} cập nhật thông tin ${b.room || 'lượt đặt'} (NV đặt: ${b.ownerName}).`);
    state.updatedAt = Date.now();
    saveState();
    return { status: 200, data: { ok: true } };
  }

  if (type === 'note') {
    const text = (body.text || '').trim();
    if (!text) return { status: 400, data: { error: 'Nội dung ghi chú trống.' } };
    pushNote(`💬 ${operatorName}: ${text}`);
    state.updatedAt = Date.now();
    saveState();
    return { status: 200, data: { ok: true } };
  }

  if (type === 'settings') {
    if (sess.role !== 'admin') {
      return { status: 403, data: { error: 'Chỉ Admin mới có quyền thay đổi cài đặt.' } };
    }
    if (body.hold !== undefined) state.settings.hold = Math.max(0.25, Number(body.hold) || 1);
    if (body.maxUsers !== undefined) state.settings.maxUsers = Math.max(1, Number(body.maxUsers) || 15);
    if (body.lock) state.settings.lock = body.lock === 'admin' ? 'admin' : 'all';
    if (typeof body.maint === 'boolean') state.settings.maint = body.maint;
    if (typeof body.maintMsg === 'string') state.settings.maintMsg = body.maintMsg.trim();
    if (body.theme && typeof body.theme === 'object') {
      state.settings.theme = { ...state.settings.theme, ...body.theme };
    }
    if (body.rooms && typeof body.rooms === 'object') {
      for (const r of state.rooms) {
        const patch = body.rooms[r.name];
        if (patch) {
          if (patch.min !== undefined) r.min = Math.max(1, Number(patch.min) || 1);
          if (patch.max !== undefined) r.max = Math.max(r.min, Number(patch.max) || r.min);
          if (typeof patch.off === 'boolean') r.off = patch.off;
          if (typeof patch.lock === 'boolean') r.lock = patch.lock;
        }
      }
    }
    pushNote(`⚙️ Admin ${operatorName} đã cập nhật cấu hình hệ thống.`);
    state.updatedAt = Date.now();
    saveState();
    return { status: 200, data: { ok: true } };
  }

  if (type === 'kickAll') {
    if (sess.role !== 'admin') {
      return { status: 403, data: { error: 'Chỉ Admin mới có quyền buộc đăng xuất.' } };
    }
    for (const [token, s] of sessions.entries()) {
      if (token !== sess.token) sessions.delete(token);
    }
    pushNote(`🚪 Admin ${operatorName} đã buộc đăng xuất tất cả nhân viên khác.`);
    state.updatedAt = Date.now();
    saveState();
    return { status: 200, data: { ok: true } };
  }

  return { status: 400, data: { error: 'Thao tác không được hỗ trợ.' } };
}

function buildStateForSession(sess) {
  runTick();
  const online = [];
  const seenNames = new Set();
  for (const s of sessions.values()) {
    if (!seenNames.has(s.name)) {
      seenNames.add(s.name);
      online.push({ name: s.name, role: s.role });
    }
  }
  return {
    version: APP_VERSION,
    today: getTodayStr(0),
    now: getNowHM(),
    updatedAt: state.updatedAt,
    rooms: state.rooms,
    bookings: state.bookings,
    history: state.history,
    notes: state.notes,
    settings: state.settings,
    alerts: [],
    online,
    me: { name: sess.name, role: sess.role }
  };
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
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-cache' });
    const stream = fs.createReadStream(pubFile);
    stream.on('error', err => {
      console.error('Lỗi đọc file tĩnh:', err.message);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      if (!res.writableEnded) res.end('Lỗi đọc tệp');
    });
    stream.pipe(res);
    return true;
  }

  if (cleanPath === '/index.html') {
    const rootIndex = path.join(__dirname, 'index.html');
    if (fs.existsSync(rootIndex) && fs.statSync(rootIndex).isFile()) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      const stream = fs.createReadStream(rootIndex);
      stream.on('error', err => {
        console.error('Lỗi đọc index.html:', err.message);
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        if (!res.writableEnded) res.end('Lỗi đọc giao diện');
      });
      stream.pipe(res);
      return true;
    }
  }

  return false;
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = urlObj.pathname;

    if (pathname === '/version' || pathname === '/healthz') {
      return sendJson(res, 200, { ok: true, server: APP_VERSION, page: APP_VERSION });
    }

    if (pathname === '/api/login' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      const role = body.role === 'admin' ? 'admin' : 'staff';
      const pass = String(body.pass || '');

      if (!name) {
        return sendJson(res, 400, { error: 'Vui lòng nhập tên đăng nhập.' });
      }
      if (role === 'admin' && pass !== ADMIN_PASSWORD) {
        return sendJson(res, 401, { error: 'Mật khẩu Admin không đúng.' });
      }
      if (role !== 'admin' && state.settings.maint) {
        return sendJson(res, 503, { error: state.settings.maintMsg || 'Hệ thống đang bảo trì.' });
      }

      purgeExpiredSessions();
      const activeNames = new Set(Array.from(sessions.values()).map(s => s.name));
      if (!activeNames.has(name) && activeNames.size >= (Number(state.settings.maxUsers) || 15)) {
        return sendJson(res, 429, { error: 'Đã đạt số lượng người dùng trực tuyến tối đa.' });
      }

      const token = crypto.randomBytes(24).toString('hex');
      const sess = { name, role, lastSeen: Date.now() };
      sessions.set(token, sess);
      pushNote(`🟢 ${name} (${role === 'admin' ? 'Admin' : 'Nhân viên'}) đã đăng nhập.`);
      state.updatedAt = Date.now();
      saveState();

      return sendJson(res, 200, {
        token,
        user: { name, role }
      });
    }

    if (pathname === '/api/logout' && req.method === 'POST') {
      const sess = getSessionFromReq(req);
      if (sess) {
        sessions.delete(sess.token);
        pushNote(`⚪ ${sess.name} đã đăng xuất.`);
        state.updatedAt = Date.now();
        saveState();
      }
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/state' && req.method === 'GET') {
      const sess = getSessionFromReq(req);
      if (!sess) {
        return sendJson(res, 401, { error: 'Phiên đăng nhập đã hết hạn.' });
      }
      if (sess.role !== 'admin' && state.settings.maint) {
        sessions.delete(sess.token);
        return sendJson(res, 503, { error: state.settings.maintMsg || 'Hệ thống đang bảo trì.' });
      }
      return sendJson(res, 200, buildStateForSession(sess));
    }

    if (pathname === '/api/act' && req.method === 'POST') {
      const sess = getSessionFromReq(req);
      if (!sess) {
        return sendJson(res, 401, { error: 'Phiên đăng nhập đã hết hạn.' });
      }
      const body = await readJsonBody(req);
      const result = handleAct(sess, body);
      return sendJson(res, result.status, result.data);
    }

    if (pathname === '/api/export' && req.method === 'GET') {
      const sess = getSessionFromReq(req);
      if (!sess) {
        return sendJson(res, 401, { error: 'Phiên đăng nhập đã hết hạn.' });
      }
      const rows = [
        ['STT', 'Phòng số', 'Ngày', 'Tên khách', 'Nhân viên đặt', 'Nhân viên thao tác', 'Số lượng khách', 'Loại lượt']
      ];
      state.history.forEach(h => {
        rows.push([
          h.walkin ? '' : h.n,
          String(h.room || '').replace(/^PHÒNG\s+/i, ''),
          h.date || '',
          h.name || '',
          h.staff || '',
          h.operator || h.staff || '',
          h.guests || 0,
          h.walkin ? 'Khách đến thẳng' : 'Tính KPI'
        ]);
      });
      const csv = '\uFEFF' + rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="lich-su-ve-nguon-v14.csv"',
        'Cache-Control': 'no-store'
      });
      return res.end(csv);
    }

    if (req.method === 'GET' && serveStatic(res, pathname)) {
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Không tìm thấy đường dẫn.' }));
  } catch (err) {
    console.error('Lỗi xử lý request:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    }
    if (!res.writableEnded) {
      res.end(JSON.stringify({ error: 'Lỗi máy chủ nội bộ.' }));
    }
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Máy chủ Quản lý Phòng & Bàn Về Nguồn v${APP_VERSION} đang chạy tại cổng ${PORT}`);
});