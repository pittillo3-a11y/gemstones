const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const Database = require('better-sqlite3');

const db = new Database(path.join(__dirname, '../data/game.db'));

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

  CREATE TABLE IF NOT EXISTS creatures (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    room_id INTEGER,
    hp INTEGER DEFAULT 20,
    max_hp INTEGER DEFAULT 20,
    hostile INTEGER DEFAULT 1
  );
`);

function seed() {
  const roomCount = db.prepare('SELECT COUNT(*) as c FROM rooms').get().c;
  if (roomCount > 0) return;

  const insertRoom = db.prepare('INSERT INTO rooms (id, name, description, indoor) VALUES (?, ?, ?, ?)');
  const insertExit = db.prepare('INSERT INTO room_exits (from_room_id, direction, to_room_id) VALUES (?, ?, ?)');

  insertRoom.run(1, 'Endor Town Square', 'The heart of Endor. Cobblestones underfoot, wooden buildings around the square, and the smell of bread and woodsmoke.', 1);
  insertRoom.run(2, 'North Street', 'The main northern street of Endor. Shops and houses line both sides.', 1);
  insertRoom.run(3, 'East Street', 'Eastern street. You hear hammering from the smithy.', 1);
  insertRoom.run(4, 'West Street', 'A quieter western street with laundry lines overhead.', 1);
  insertRoom.run(5, 'South Gate', 'The southern gate of Endor. A path leads out toward the hills.', 1);
  insertRoom.run(6, 'Rusty Flagon Common Room', 'The common room of the Rusty Flagon inn. A fire burns in the hearth.', 1);
  insertRoom.run(7, 'Smithy', 'A hot, noisy smithy. Tools hang on the walls and a sword rests on the anvil.', 1);
  insertRoom.run(8, 'General Store', 'Shelves packed with everyday goods.', 1);

  insertExit.run(1, 'north', 2); insertExit.run(2, 'south', 1);
  insertExit.run(1, 'east', 3); insertExit.run(3, 'west', 1);
  insertExit.run(1, 'west', 4); insertExit.run(4, 'east', 1);
  insertExit.run(1, 'south', 5); insertExit.run(5, 'north', 1);
  insertExit.run(4, 'south', 6); insertExit.run(6, 'north', 4);
  insertExit.run(3, 'east', 7); insertExit.run(7, 'west', 3);
  insertExit.run(4, 'west', 8); insertExit.run(8, 'east', 4);

  // Templates
  const t = db.prepare('INSERT INTO item_templates (id, name, short_desc, long_desc, wearable, container) VALUES (?, ?, ?, ?, ?, ?)');
  t.run(1, 'rusty sword', 'a rusty sword', 'A worn short sword with a nicked edge.', 0, 0);
  t.run(2, 'leather backpack', 'a leather backpack', 'A simple leather pack.', 1, 1);
  t.run(3, 'loaf of bread', 'a loaf of bread', 'A fresh loaf.', 0, 0);
  t.run(4, 'iron sword', 'an iron sword', 'A newly forged iron sword.', 0, 0);

  // Instances in rooms
  const i = db.prepare('INSERT INTO item_instances (template_id, location_type, location_id) VALUES (?, ?, ?)');
  i.run(1, 'room', 1);
  i.run(2, 'room', 1);
  i.run(3, 'room', 6);
  i.run(4, 'room', 7);

  // Creature
  db.prepare('INSERT INTO creatures (name, description, room_id, hp, max_hp) VALUES (?, ?, ?, ?, ?)').run(
    'giant rat', 'A large mangy rat with yellow teeth.', 5, 18, 18
  );

  console.log('Seeded starting world.');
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

function itemsInRoom(roomId) {
  return db.prepare(`
    SELECT ii.id, COALESCE(ii.custom_name, it.name) as name, it.short_desc
    FROM item_instances ii
    JOIN item_templates it ON ii.template_id = it.id
    WHERE ii.location_type = 'room' AND ii.location_id = ?
  `).all(roomId);
}

function playerItems(charId) {
  return db.prepare(`
    SELECT ii.id, COALESCE(ii.custom_name, it.name) as name, ii.worn, it.wearable
    FROM item_instances ii
    JOIN item_templates it ON ii.template_id = it.id
    WHERE ii.location_type = 'character' AND ii.location_id = ?
  `).all(charId);
}

function creaturesInRoom(roomId) {
  return db.prepare('SELECT * FROM creatures WHERE room_id = ? AND hp > 0').all(roomId);
}

function describeRoom(room) {
  if (!room) return 'You are nowhere.';
  const exits = getExits(room.id).map(e => e.direction).join(', ') || 'none';
  const items = itemsInRoom(room.id);
  const creats = creaturesInRoom(room.id);
  let t = `${room.name}\n${room.description}\nObvious exits: ${exits}`;
  if (items.length) t += '\nYou also see: ' + items.map(i => i.short_desc || i.name).join(', ');
  if (creats.length) t += '\nCreatures here: ' + creats.map(c => c.name).join(', ');
  return t;
}

function findItem(char, name, preferMine = false) {
  const n = name.toLowerCase();
  if (preferMine || n.startsWith('my ')) {
    const clean = n.replace(/^my\s+/, '');
    return db.prepare(`
      SELECT ii.*, COALESCE(ii.custom_name, it.name) as name
      FROM item_instances ii JOIN item_templates it ON ii.template_id = it.id
      WHERE ii.location_type = 'character' AND ii.location_id = ? AND lower(COALESCE(ii.custom_name, it.name)) LIKE ?
    `).get(char.id, `%${clean}%`);
  }
  // room first, then inventory
  let item = db.prepare(`
    SELECT ii.*, COALESCE(ii.custom_name, it.name) as name
    FROM item_instances ii JOIN item_templates it ON ii.template_id = it.id
    WHERE ii.location_type = 'room' AND ii.location_id = ? AND lower(COALESCE(ii.custom_name, it.name)) LIKE ?
  `).get(char.location_room_id, `%${n}%`);
  if (!item) {
    item = db.prepare(`
      SELECT ii.*, COALESCE(ii.custom_name, it.name) as name
      FROM item_instances ii JOIN item_templates it ON ii.template_id = it.id
      WHERE ii.location_type = 'character' AND ii.location_id = ? AND lower(COALESCE(ii.custom_name, it.name)) LIKE ?
    `).get(char.id, `%${n}%`);
  }
  return item;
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
        db.prepare(`INSERT INTO characters (name, stats, skills, location_room_id, created_at)
                    VALUES (?, ?, '{}', 1, ?)`).run(name, stats, Date.now());
        char = db.prepare('SELECT * FROM characters WHERE name = ?').get(name);
        send(ws, { type: 'text', text: `Welcome to Gemstones, ${name}.` });
      } else {
        send(ws, { type: 'text', text: `Welcome back, ${name}.` });
      }
      clients.set(ws, char);
      send(ws, { type: 'text', text: describeRoom(getRoom(char.location_room_id)) });
      send(ws, { type: 'inventory', items: playerItems(char.id) });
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
      const map = { n:'north', s:'south', e:'east', w:'west', u:'up', d:'down' };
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
    else if (verb === 'get' || verb === 'take') {
      const name = parts.slice(1).join(' ');
      const item = findItem(char, name);
      if (item && item.location_type === 'room') {
        db.prepare('UPDATE item_instances SET location_type = ?, location_id = ? WHERE id = ?').run('character', char.id, item.id);
        send(ws, { type: 'text', text: `You pick up the ${item.name}.` });
        send(ws, { type: 'inventory', items: playerItems(char.id) });
      } else {
        send(ws, { type: 'text', text: 'You do not see that here.' });
      }
    }
    else if (verb === 'drop') {
      const name = parts.slice(1).join(' ');
      const item = findItem(char, name, true);
      if (item) {
        db.prepare('UPDATE item_instances SET location_type = ?, location_id = ?, worn = 0 WHERE id = ?').run('room', char.location_room_id, item.id);
        send(ws, { type: 'text', text: `You drop the ${item.name}.` });
        send(ws, { type: 'inventory', items: playerItems(char.id) });
      } else {
        send(ws, { type: 'text', text: 'You are not carrying that.' });
      }
    }
    else if (verb === 'wear') {
      const name = parts.slice(1).join(' ');
      const item = findItem(char, name, true);
      if (item) {
        const tmpl = db.prepare('SELECT wearable FROM item_templates WHERE id = ?').get(item.template_id);
        if (tmpl && tmpl.wearable) {
          db.prepare('UPDATE item_instances SET worn = 1 WHERE id = ?').run(item.id);
          send(ws, { type: 'text', text: `You wear the ${item.name}.` });
          send(ws, { type: 'inventory', items: playerItems(char.id) });
        } else {
          send(ws, { type: 'text', text: 'You cannot wear that.' });
        }
      } else {
        send(ws, { type: 'text', text: 'You are not carrying that.' });
      }
    }
    else if (['i','inv','inventory'].includes(verb)) {
      const items = playerItems(char.id);
      send(ws, { type: 'text', text: items.length ? 'You are carrying:\n' + items.map(i => `  ${i.name}${i.worn ? ' (worn)' : ''}`).join('\n') : 'You are not carrying anything.' });
      send(ws, { type: 'inventory', items });
    }
    else if (verb === 'attack' || verb === 'kill') {
      const t = parts.slice(1).join(' ');
      const cr = db.prepare('SELECT * FROM creatures WHERE room_id = ? AND hp > 0 AND lower(name) LIKE ?').get(char.location_room_id, `%${t}%`);
      if (!cr) return send(ws, { type: 'text', text: 'Nothing like that here.' });
      const dmg = 4 + Math.floor(Math.random() * 6);
      const nh = cr.hp - dmg;
      let out = `You strike the ${cr.name} for ${dmg} damage.`;
      if (nh <= 0) {
        db.prepare('UPDATE creatures SET hp = 0 WHERE id = ?').run(cr.id);
        out += `\nThe ${cr.name} collapses and dies.`;
      } else {
        db.prepare('UPDATE creatures SET hp = ? WHERE id = ?').run(nh, cr.id);
        out += ` It has ${nh} health remaining.`;
        const bite = 2 + Math.floor(Math.random() * 5);
        const php = Math.max(0, char.hp_current - bite);
        char.hp_current = php;
        db.prepare('UPDATE characters SET hp_current = ? WHERE id = ?').run(php, char.id);
        out += `\nThe ${cr.name} hits you for ${bite}. You have ${php} health.`;
      }
      send(ws, { type: 'text', text: out });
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
      send(ws, { type: 'text', text: 'Commands: look, go, get, drop, wear, inventory, attack, score, stand' });
    }
  });

  ws.on('close', () => clients.delete(ws));
});

server.listen(8080, '0.0.0.0', () => {
  console.log('Project Gemstones listening on 8080');
});
