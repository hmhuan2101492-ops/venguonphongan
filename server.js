// ... existing code ...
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
  if (EMBED[cleanPath]) {
    const mime = cleanPath.endsWith('.json')
      ? 'application/json; charset=utf-8'
      : cleanPath.endsWith('.js')
        ? 'application/javascript; charset=utf-8'
        : 'text/html; charset=utf-8';
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-cache' });
    res.end(EMBED[cleanPath]);
    return true;
  }
  return false;
}

function handleAct(sess, body) {
// ... existing code ...
const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = urlObj.pathname;

    if (pathname === '/version' || pathname === '/healthz') {
      return sendJson(res, 200, { ok: true, server: APP_VERSION, page: APP_VERSION });
    }

    if (pathname === '/api/login' && req.method === 'POST') {
// ... existing code ...
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Máy chủ Quản lý Phòng & Bàn Về Nguồn v${APP_VERSION} đang chạy tại cổng ${PORT}`);
});