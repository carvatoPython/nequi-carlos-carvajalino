const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const Database = require('better-sqlite3');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD; // OBLIGATORIO en producción

// --- Autenticación básica (protege el dashboard) ---
function basicAuth(req, res, next) {
  if (!ADMIN_PASSWORD) {
    return res.status(500).send('Falta configurar ADMIN_PASSWORD en el servidor.');
  }
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Basic ')) {
    res.set('WWW-Authenticate', 'Basic realm="TrackOne Admin"');
    return res.status(401).send('Autenticación requerida.');
  }
  const decoded = Buffer.from(header.slice(6), 'base64').toString();
  const sep = decoded.indexOf(':');
  const user = decoded.slice(0, sep);
  const pass = decoded.slice(sep + 1);
  if (user === ADMIN_USER && pass === ADMIN_PASSWORD) {
    return next();
  }
  res.set('WWW-Authenticate', 'Basic realm="TrackOne Admin"');
  return res.status(401).send('Credenciales incorrectas.');
}

// --- Base de datos ---
const db = new Database(path.join(__dirname, 'trackone.db'));
db.exec(`
  CREATE TABLE IF NOT EXISTS devices (
    device_id TEXT PRIMARY KEY,
    label TEXT,
    first_seen TEXT,
    last_seen TEXT,
    lat REAL,
    lng REAL,
    accuracy REAL,
    battery REAL,
    user_agent TEXT,
    reports INTEGER DEFAULT 0
  )
`);

const upsertStmt = db.prepare(`
  INSERT INTO devices (device_id, label, first_seen, last_seen, lat, lng, accuracy, battery, user_agent, reports)
  VALUES (@device_id, @label, @now, @now, @lat, @lng, @accuracy, @battery, @user_agent, 1)
  ON CONFLICT(device_id) DO UPDATE SET
    last_seen = @now,
    lat = @lat,
    lng = @lng,
    accuracy = @accuracy,
    battery = @battery,
    user_agent = @user_agent,
    reports = reports + 1
`);

const getAllStmt = db.prepare('SELECT * FROM devices ORDER BY last_seen DESC');
const getOneStmt = db.prepare('SELECT * FROM devices WHERE device_id = ?');

// --- Middleware base ---
app.use(express.json());

// --- Rutas protegidas (deben ir ANTES del static público) ---
app.get('/dashboard.html', basicAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'private', 'dashboard.html'));
});
app.use('/api/devices', basicAuth);
app.use('/socket.io', basicAuth);

// --- Archivos públicos (track.html, index.html) ---
app.use(express.static(path.join(__dirname, 'public')));

// --- API ---
app.post('/api/report', (req, res) => {
  const { device_id, label, lat, lng, accuracy, battery } = req.body || {};

  if (!device_id || typeof lat !== 'number' || typeof lng !== 'number') {
    return res.status(400).json({ ok: false, error: 'Faltan datos (device_id, lat, lng)' });
  }

  const existing = getOneStmt.get(device_id);
  const isNewDevice = !existing;
  const now = new Date().toISOString();

  upsertStmt.run({
    device_id,
    label: label || (existing ? existing.label : `Dispositivo ${device_id.slice(0, 5)}`),
    now,
    lat,
    lng,
    accuracy: accuracy ?? null,
    battery: battery ?? null,
    user_agent: req.get('user-agent') || null,
  });

  const record = getOneStmt.get(device_id);

  io.to('dashboard').emit('device:update', { device: record, isNewDevice });

  res.json({ ok: true, isNewDevice });
});

app.get('/api/devices', (req, res) => {
  res.json(getAllStmt.all());
});

// --- Sockets ---
io.on('connection', (socket) => {
  socket.on('join:dashboard', () => {
    socket.join('dashboard');
  });
});

server.listen(PORT, () => {
  console.log(`TrackOne MVP corriendo en puerto ${PORT}`);
});