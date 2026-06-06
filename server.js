const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_FILE = path.join(__dirname, 'db.json');

app.use(express.json());
app.use(express.static(__dirname));

if (!fs.existsSync(DB_FILE)) {
  fs.writeFileSync(DB_FILE, JSON.stringify({ users: {}, games: {}, challenges: {} }, null, 2));
}

// Tuzatilgan readDB funksiyasi - eski fayllar bilan ishlaydi
function readDB() {
  try {
    const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    return {
      users: data.users || {},
      games: data.games || {},
      challenges: data.challenges || {}
    };
  } catch {
    return { users: {}, games: {}, challenges: {} };
  }
}

function writeDB(data) { fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2)); }

const sseClients = {};
function notifyClients(gameId, data) {
  const clients = sseClients[gameId] || [];
  const msg = `data: ${JSON.stringify(data)}\n\n`;
  clients.forEach(res => { try { res.write(msg); } catch {} });
}

// ═══════════════ AUTH API (Parolsiz) ═══════════════
app.post('/api/login', (req, res) => {
  const { username } = req.body;
  if (!username) return res.status(400).json({ error: 'Username kerak' });
  const db = readDB();
  
  // Agar foydalanuvchi yo'q bo'lsa, avtomatik yaratamiz
  if (!db.users[username]) {
    db.users[username] = { online: true, currentGame: null };
  } else {
    db.users[username].online = true;
  }
  writeDB(db);
  res.json({ ok: true, username });
});

// ═══════════════ SEARCH & CHALLENGE API ═══════════════
app.get('/api/users/search/:username', (req, res) => {
  const db = readDB();
  const user = db.users[req.params.username];
  if (user) res.json({ username: req.params.username, online: user.online });
  else res.status(404).json({ error: 'Foydalanuvchi topilmadi' });
});

app.post('/api/challenge', (req, res) => {
  const { from, to } = req.body;
  if (from === to) return res.status(400).json({ error: "O'zingizni challenge qila olmaysiz" });
  const db = readDB();
  if (!db.users[to]) return res.status(404).json({ error: 'Raqib topilmadi' });
  const chId = Math.random().toString(36).slice(2,8);
  db.challenges[chId] = { from, to, status: 'pending', createdAt: Date.now() };
  writeDB(db);
  notifyClients('user_'+to, { type: 'new_challenge', from });
  res.json({ ok: true, challengeId: chId });
});

app.get('/api/challenges/:username', (req, res) => {
  const db = readDB();
  const challenges = Object.entries(db.challenges)
    .filter(([id, ch]) => ch.to === req.params.username && ch.status === 'pending')
    .map(([id, ch]) => ({ id, from: ch.from }));
  res.json(challenges);
});

app.post('/api/challenge/:id/accept', (req, res) => {
  const db = readDB();
  const ch = db.challenges[req.params.id];
  if (!ch || ch.to !== req.body.username) return res.status(400).json({ error: 'Xato' });
  
  ch.status = 'accepted';
  const gameId = Math.random().toString(36).slice(2,8).toUpperCase();
  db.games[gameId] = {
    board: [['r','n','b','q','k','b','n','r'],['p','p','p','p','p','p','p','p'],[null,null,null,null,null,null,null,null],[null,null,null,null,null,null,null,null],[null,null,null,null,null,null,null,null],[null,null,null,null,null,null,null,null],['P','P','P','P','P','P','P','P'],['R','N','B','Q','K','B','N','R']],
    turn:'white', enPassant:null, castling:{WK:true,WQ:true,BK:true,BQ:true}, captured:{white:[],black:[]}, lastMove:null, status:'playing', winner:null,
    createdAt: new Date().toISOString(), whiteTime:600, blackTime:600,
    whitePlayer: ch.from, blackPlayer: ch.to, chat: []
  };
  db.users[ch.from].currentGame = gameId;
  db.users[ch.to].currentGame = gameId;
  writeDB(db);
  
  notifyClients('user_'+ch.from, { type: 'game_start', gameId, color: 'white' });
  notifyClients('user_'+ch.to, { type: 'game_start', gameId, color: 'black' });
  res.json({ ok: true, gameId, color: 'black' });
});

// ═══════════════ GAME API ═══════════════
app.post('/api/games', (req, res) => {
  const { id, state } = req.body;
  const db = readDB();
  if (db.games[id]) return res.status(409).json({ error: 'Bunday ID mavjud' });
  db.games[id] = state;
  writeDB(db);
  res.status(201).json({ ok: true, id });
});

app.get('/api/games/:id', (req, res) => {
  const id = req.params.id.toUpperCase();
  const db = readDB();
  if (!db.games[id]) return res.status(404).json({ error: 'O\'yin topilmadi' });
  res.json(db.games[id]);
});

app.put('/api/games/:id', (req, res) => {
  const id = req.params.id.toUpperCase();
  const db = readDB();
  if (!db.games[id]) return res.status(404).json({ error: 'O\'yin topilmadi' });
  
  if (req.body.chatMsg) {
    if(!db.games[id].chat) db.games[id].chat = [];
    db.games[id].chat.push(req.body.chatMsg);
    delete req.body.chatMsg;
  }
  
  db.games[id] = { ...db.games[id], ...req.body };
  writeDB(db);
  notifyClients(id, db.games[id]);
  res.json({ ok: true });
});

app.get('/api/games/:id/events', (req, res) => {
  const id = req.params.id.startsWith('user_') ? req.params.id : req.params.id.toUpperCase();
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
  res.write('data: {"type":"connected"}\n\n');
  if (!sseClients[id]) sseClients[id] = [];
  sseClients[id].push(res);
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
  req.on('close', () => { clearInterval(ping); sseClients[id] = (sseClients[id] || []).filter(r => r !== res); });
});

app.listen(PORT, () => {
  console.log(`\n♟  Shaxmat serveri ishga tushdi!`);
  console.log(`🌐 http://localhost:${PORT}`);
});