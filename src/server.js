const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const Database = require('better-sqlite3');

const db = new Database(path.join(__dirname, '../data/game.db'));

// Core schema aligned with Project Gemstones planning
db.exec(`
  CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    indoor INTEGER DEFAULT 1,
    light INTEGER DEFAULT 5,
    flags TEXT,
    owner_id INTEGER,
    notes TEXT
  );

  CREATE TABLE IF NOT EXISTS room_exits (
    from_room_id INTEGER,
    direction TEXT,
    to_room_id INTEGER,
    door INTEGER DEFAULT 0,
    locked INTEGER DEFAULT 0,
    hidden INTEGER DEFAULT 0,
    PRIMARY KEY (from_room_id, direction)
  );

  CREATE TABLE IF NOT EXISTS characters (
    id INTEGER PRIMARY KEY,
    name TEXT UNIQUE NOT NULL,
    level INTEGER DEFAULT 1,
    exp_absorbed INTEGER DEFAULT 0,
    exp_pool INTEGER DEFAULT 0,
    stats TEXT,
    skills TEXT,
    spell_circles TEXT,
    hp_current INTEGER DEFAULT 350,
    hp_max INTEGER DEFAULT 350,
    mana_current INTEGER DEFAULT 20,
    mana_max INTEGER DEFAULT 20,
    posture TEXT DEFAULT 'standing',
    location_room_id INTEGER DEFAULT 1,
    auto_stand INTEGER DEFAULT 0,
    created_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS item_templates (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    aliases TEXT,
    short_desc TEXT,
    long_desc TEXT,
    type TEXT,
    weight INTEGER DEFAULT 1,
    value INTEGER DEFAULT 0,
    wearable INTEGER DEFAULT 0,
    container INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS item_instances (
    id INTEGER PRIMARY KEY,
    template_id INTEGER,
    custom_name TEXT,
    location_type TEXT,
    location_id INTEGER,
    worn INTEGER DEFAULT 0,
    properties_override TEXT
  );
`);

function seed() {
  const roomCount = db.prepare('SELECT COUNT(*) as c FROM rooms').get().c;
  if (roomCount > 0) return;

  const insertRoom = db.prepare('INSERT INTO rooms (id, name, description, indoor) VALUES (?, ?, ?, ?)');
  const insertExit = db.prepare('INSERT INTO room_exits (from_room_id, direction, to_room_id) VALUES (?, ?, ?)');

  // Minimal Endor-style starting set
  insertRoom.run(1, 'Endor Town Square', 'The heart of Endor. Cobblestones underfoot, wooden buildings around the square, and the smell of bread and woodsmoke.', 1);
  insertRoom.run(2, 'North Street', 'The main northern street of Endor. Shops and houses line both sides.', 1);
  insertRoom.run(3, 'East Street', 'Eastern street. You hear hammering from the smithy.', 1);
  insertRoom.run(4, 'West Street', 'A quieter western street with laundry lines overhead.', 1);
  insertRoom.run(5, 'South Gate', 'The southern gate of Endor. A path leads out toward the hills.', 1);
  insertRoom.run(6, 'Rusty Flagon Common Room', 'The common room of the Rusty Flagon inn. A fire burns in the hearth.', 1);
  insertRoom.run(7, 'Smithy', 'A hot, noisy smithy. Tools hang on the walls and a sword rests on the anvil.', 1);
  insertRoom.run(8, 'General Store', 'Shelves packed with everyday goods.', 1);

  insertExit.run(1, 'north', 2);
  insertExit.run(2, 'south', 1);
  insertExit.run(1, 'east', 3);
  insertExit.run(3, 'west', 1);
  insertExit.run(1, 'west', 4);
  insertExit.run(4, 'east', 1);
  insertExit.run(1, 'south', 5);
  insertExit.run(5, 'north', 1);
  insertExit.run(4, 'south', 6);
  insertExit.run(6, 'north', 4);
  insertExit.run(3, 'east', 7);
  insertExit.run(7, 'west', 3);
  insertExit.run(4, 'west', 8);
  insertExit.run(8, 'east', 4);

  console.log('Seeded starting rooms.');
}
seed();

const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(fs.readFileSync(path.join(__dirname, '../public/index.html')));
  } else {
    res.writeHead(404);
    res.end('Not found');
  }
});

const wss = new WebSocket.Server({ server });
const clients = new Map();

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function getRoom(id) {
  return db.prepare('SELECT * FROM rooms WHERE id = ?').get(id);
}

function getExits(roomId) {
  return db.prepare('SELECT direction, to_room_id FROM room_exits WHERE from_room_id = ?').all(roomId);
}

function describeRoom(room) {
  if (!room) return 'You are nowhere.';
  const exits = getExits(room.id).map(e => e.direction).join(', ') || 'none';
  return `${room.name}\n${room.description}\nObvious exits: ${exits}`;
}

wss.on('connection', ws => {
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'login') {
      const name = (msg.name || 'Traveler').trim().slice(0, 24);
      let char = db.prepare('SELECT * FROM characters WHERE name = ?').get(name);
      if (!char) {
        const stats = JSON.stringify({ str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 });
        const skills = JSON.stringify({});
        db.prepare(`INSERT INTO characters (name, stats, skills, location_room_id, created_at)
                    VALUES (?, ?, ?, 1, ?)`).run(name, stats, skills, Date.now());
        char = db.prepare('SELECT * FROM characters WHERE name = ?').get(name);
        send(ws, { type: 'text', text: `Welcome to Gemstones, ${name}.` });
      } else {
        send(ws, { type: 'text', text: `Welcome back, ${name}.` });
      }
      clients.set(ws, char);
      send(ws, { type: 'text', text: describeRoom(getRoom(char.location_room_id)) });
      return;
    }

    const char = clients.get(ws);
    if (!char || msg.type !== 'command') return;

    const rawCmd = (msg.text || '').trim();
    const lower = rawCmd.toLowerCase();
    const parts = lower.split(/\s+/);
    const verb = parts[0];

    if (verb === 'look' || verb === 'l') {
      send(ws, { type: 'text', text: describeRoom(getRoom(char.location_room_id)) });
    }
    else if (verb === 'go' || ['n','north','s','south','e','east','w','west','u','up','d','down'].includes(verb)) {
      let dir = verb === 'go' ? parts[1] : verb;
      const map = { n: 'north', s: 'south', e: 'east', w: 'west', u: 'up', d: 'down' };
      dir = map[dir] || dir;
      const exit = db.prepare('SELECT to_room_id FROM room_exits WHERE from_room_id = ? AND direction = ?').get(char.location_room_id, dir);
      if (exit) {
        char.location_room_id = exit.to_room_id;
        db.prepare('UPDATE characters SET location_room_id = ? WHERE id = ?').run(char.location_room_id, char.id);
        send(ws, { type: 'text', text: `You go ${dir}.\n\n${describeRoom(getRoom(char.location_room_id))}` });
      } else {
        send(ws, { type: 'text', text: 'You cannot go that way.' });
      }
    }
    else if (verb === 'score' || verb === 'info') {
      send(ws, { type: 'text', text: `${char.name} (Level ${char.level})\nHP: ${char.hp_current}/${char.hp_max}   Mana: ${char.mana_current}/${char.mana_max}\nPosture: ${char.posture}` });
    }
    else if (verb === 'stand') {
      if (parts[1] === 'auto') {
        char.auto_stand = char.auto_stand ? 0 : 1;
        db.prepare('UPDATE characters SET auto_stand = ? WHERE id = ?').run(char.auto_stand, char.id);
        send(ws, { type: 'text', text: char.auto_stand ? 'Auto-stand enabled.' : 'Auto-stand disabled.' });
      } else {
        char.posture = 'standing';
        db.prepare('UPDATE characters SET posture = ? WHERE id = ?').run('standing', char.id);
        send(ws, { type: 'text', text: 'You stand up.' });
      }
    }
    else {
      send(ws, { type: 'text', text: 'Commands: look, go [dir], score, stand, stand auto' });
    }
  });

  ws.on('close', () => clients.delete(ws));
});

server.listen(8080, '0.0.0.0', () => {
  console.log('Project Gemstones listening on 8080');
});
