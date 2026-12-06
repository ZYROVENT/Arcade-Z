import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { WebSocketServer, WebSocket } from 'ws';
import { createClient } from '@supabase/supabase-js';

dotenv.config();

const PORT = Number(process.env.PORT) || 10000;
const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim();
const SUPABASE_SERVICE_ROLE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || 'http://localhost:3000,https://kestrel-protocol-sigma.vercel.app')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

function isOriginAllowed(origin) {
  if (!origin) return true;
  if (ALLOWED_ORIGINS.includes('*') || ALLOWED_ORIGINS.includes(origin)) return true;
  try {
    const u = new URL(origin);
    if (u.protocol === 'https:' && u.hostname.endsWith('.vercel.app')) return true;
  } catch {
    // ignore invalid origin URL
  }
  return false;
}

// ----------------------------------------------------------------------------
// LÍMITES AUTORITATIVOS (los decide el servidor, nunca el cliente)
// ----------------------------------------------------------------------------
const MAX_CUSTOM_ROOMS = Number(process.env.MAX_CUSTOM_ROOMS) || 60;
const ROOM_CREATE_LIMIT = 6; // salas por IP
const ROOM_CREATE_WINDOW_MS = 10 * 60_000;
const EMPTY_ROOM_TTL_MS = 120_000;
const STATE_MAX_PER_SEC = 60;
const HIT_MAX_PER_WINDOW = 12;
const HIT_WINDOW_MS = 500;
const MAX_HITS_PER_SEC = 20;
const MAX_HIT_RANGE = 220;
const CHAT_MAX_IN_WINDOW = 3;
const CHAT_WINDOW_MS = 2000;
const HEIST_COOLDOWN_MS = 45_000;
const PLAYER_HEIST_COOLDOWN_MS = 45_000;
const MAX_HEIST_REWARD = 5000;

const supabaseAdmin =
  SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY
    ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null;

const VALID_MODES = new Set(['ciudad', 'atraco', 'botin']);
const VALID_MAPS = new Set(['justice_city', 'dust_citadel', 'cyber_nexus', 'custom']);
const VALID_CAPACITIES = new Set([8, 12, 16]);
const VALID_WEAPONS = new Set([
  'rifle',
  'm4a1',
  'smg',
  'p90',
  'shotgun',
  'sniper',
  'minigun',
  'rpg',
  'glock',
  'usp',
  'pistol',
  'duals',
  'combat_knife',
  'karambit',
  'butterfly',
  'pan',
  'axe',
  'knife',
  'grenade',
  'c4',
]);

const WEAPON_MAX_DAMAGE = {
  rifle: 88,
  m4a1: 78,
  smg: 46,
  p90: 46,
  shotgun: 165,
  sniper: 300,
  minigun: 48,
  rpg: 200,
  glock: 58,
  usp: 84,
  pistol: 138,
  duals: 60,
  combat_knife: 120,
  karambit: 145,
  butterfly: 145,
  pan: 160,
  axe: 175,
  knife: 190,
  grenade: 185,
  c4: 260,
};

// Cosméticos válidos y su bando. Los exclusivos solo se aplican al equipo que
// corresponde: policía (ct) o malandros (t).
const COSMETIC_FACTIONS = {
  helmet: {
    tactical: 'any',
    specops: 'ct',
    exo: 'ct',
    beret: 't',
    cap: 'ct',
    beanie: 'any',
    bandana: 'any',
    none: 'any',
  },
  suit: { cobalt: 'ct', stealth: 't', cyber: 'any', gold_ops: 'ct', crimson: 't' },
  killEffect: { default: 'any', plasma: 'any', ember: 't', cyber: 'ct' },
  shirt: {
    plain: 'any',
    stripes: 'any',
    camo: 'ct',
    punk: 't',
    number: 'any',
    plaid: 'any',
    hazard: 'ct',
    tie: 'ct',
    skull: 't',
    gradient: 'any',
    jungle: 'ct',
    retro: 'any',
    jersey: 'ct',
    checker: 'any',
  },
  pants: {
    tactical: 'any',
    cargo: 'any',
    jeans: 'any',
    sweatpants: 'any',
    baggy: 'any',
    ripped: 'any',
  },
  gloves: { none: 'any', tactical: 'any', leather: 't', fingerless: 'any', riot: 'ct' },
  outfit: { tactical: 'any', casual: 'any' },
  hair: {
    none: 'any',
    buzz: 'any',
    short: 'any',
    fade: 'any',
    long: 'any',
    mohawk: 'any',
    bun: 'any',
    afro: 'any',
    ponytail: 'any',
    wavy: 'any',
    undercut: 'any',
    long_man: 'any',
  },
  mask: { none: 'any', balaclava: 'any', halfmask: 'any' },
  beard: { none: 'any', stubble: 'any', goatee: 'any', full: 'any' },
  glasses: { none: 'any', goggles: 'any', shades: 'any', round: 'any' },
  face: { classic: 'any', scar: 'any', freckles: 'any', stern: 'any' },
};

const DEFAULT_COSMETICS = {
  helmet: 'tactical',
  suit: 'cobalt',
  killEffect: 'default',
  shirt: 'plain',
  shirtColor: '#38BDF8',
};

function clampNum(v, min, max, fallback = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeText(v, maxLen = 24, fallback = 'Operador') {
  if (typeof v !== 'string') return fallback;
  const cleaned = v.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, maxLen);
  return cleaned || fallback;
}

function sanitizeClanTag(v) {
  if (typeof v !== 'string') return null;
  const tag = v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  return tag.length >= 2 ? tag : null;
}

function pickCosmetic(slot, value, team, fallback, enforceTeam) {
  const table = COSMETIC_FACTIONS[slot] || {};
  const allowed = table[value];
  if (!allowed) return fallback;
  if (enforceTeam && allowed !== 'any' && allowed !== team) return fallback;
  return value;
}

function sanitizeCosmetics(c, team = 'ct', enforceTeam = true) {
  const src = c && typeof c === 'object' ? c : {};
  const rawColor = typeof src.shirtColor === 'string' ? src.shirtColor : '';
  const shirtColor = /^#[0-9a-fA-F]{6}$/.test(rawColor)
    ? rawColor.toUpperCase()
    : DEFAULT_COSMETICS.shirtColor;
  const defaultSuit = team === 't' ? 'crimson' : 'cobalt';
  return {
    helmet: pickCosmetic('helmet', src.helmet, team, DEFAULT_COSMETICS.helmet, enforceTeam),
    suit: pickCosmetic('suit', src.suit, team, defaultSuit, enforceTeam),
    killEffect: pickCosmetic('killEffect', src.killEffect, team, DEFAULT_COSMETICS.killEffect, enforceTeam),
    shirt: pickCosmetic('shirt', src.shirt, team, DEFAULT_COSMETICS.shirt, enforceTeam),
    shirtColor,
    vest: src.vest === false ? false : true,
    pants: pickCosmetic('pants', src.pants, team, 'tactical', enforceTeam),
    pantsColor: /^#[0-9a-fA-F]{6}$/.test(typeof src.pantsColor === 'string' ? src.pantsColor : '')
      ? src.pantsColor.toUpperCase()
      : '#243447',
    gloves: pickCosmetic('gloves', src.gloves, team, 'tactical', enforceTeam),
    glovesColor: /^#[0-9a-fA-F]{6}$/.test(typeof src.glovesColor === 'string' ? src.glovesColor : '')
      ? src.glovesColor.toUpperCase()
      : '#1F2937',
    outfit: pickCosmetic('outfit', src.outfit, team, 'tactical', enforceTeam),
    hair: pickCosmetic('hair', src.hair, team, 'none', enforceTeam),
    hairColor: /^#[0-9a-fA-F]{6}$/.test(typeof src.hairColor === 'string' ? src.hairColor : '')
      ? src.hairColor.toUpperCase()
      : '#2B2118',
    glasses: pickCosmetic('glasses', src.glasses, team, 'goggles', enforceTeam),
    face: pickCosmetic('face', src.face, team, 'classic', enforceTeam),
    mask: pickCosmetic('mask', src.mask, team, 'none', enforceTeam),
    beard: pickCosmetic('beard', src.beard, team, 'none', enforceTeam),
  };
}

function toPublicPlayer(p) {
  return {
    clientId: p.clientId,
    name: p.name,
    clanTag: p.clanTag,
    team: p.team,
    criminalPhase: p.criminalPhase,
    x: p.x,
    y: p.y,
    z: p.z,
    yaw: p.yaw,
    pitch: p.pitch,
    anim: p.anim,
    weapon: p.weapon,
    hp: p.hp,
    maxHp: p.maxHp,
    armor: p.armor,
    alive: p.alive,
    kills: p.kills,
    deaths: p.deaths,
    headshots: p.headshots,
    score: p.score,
    vehicleId: p.vehicleId,
    cosmetics: p.cosmetics,
  };
}

// ----------------------------------------------------------------------------
// EXPRESS HTTP + CORS + REST API
// ----------------------------------------------------------------------------
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '512kb' }));
app.use(
  cors({
    origin(origin, cb) {
      return cb(null, isOriginAllowed(origin));
    },
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    optionsSuccessStatus: 204,
  })
);

// Rechazo limpio (403 JSON) en vez de un 500 del middleware de CORS
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (!isOriginAllowed(origin)) {
    return res.status(403).json({ error: 'Origen no autorizado' });
  }
  next();
});

// Rate limit en memoria (por clave: IP, socket, etc.)
const rateBuckets = new Map();
function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.start >= windowMs) {
    bucket = { start: now, count: 0 };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  return bucket.count <= limit;
}

setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets) {
    if (now - bucket.start > 10 * 60_000) rateBuckets.delete(key);
  }
}, 5 * 60_000);

// ----------------------------------------------------------------------------
// ESTADO AUTORITATIVO DE SALAS EN MEMORIA
// ----------------------------------------------------------------------------
const rooms = new Map();

function createRoomRecord({ id, name, mode, mapId, maxPlayers, isDefault = false, customBlueprint = null }) {
  const room = {
    id,
    name: sanitizeText(name, 42, 'Sala Táctica'),
    mode: VALID_MODES.has(mode) ? mode : 'ciudad',
    mapId: VALID_MAPS.has(mapId) ? mapId : 'justice_city',
    maxPlayers: VALID_CAPACITIES.has(Number(maxPlayers)) ? Number(maxPlayers) : 16,
    isDefault,
    customBlueprint,
    createdAt: Date.now(),
    matchStartedAt: Date.now(),
    ctScore: 0,
    tScore: 0,
    round: 1,
    bomb: {
      status: 'carrying',
      site: null,
      timer: 40,
      carrierId: null,
    },
    ctf: {
      ctCaptures: 0,
      tCaptures: 0,
      ctFlagStatus: 'base',
      tFlagStatus: 'base',
      ctHolderId: null,
      tHolderId: null,
    },
    heistCooldowns: new Map(), // heistId -> readyAtMs
    vehicles: new Map(), // vehicleId -> { id, kind, x, y, z, yaw, pitch, roll, speed, driverId, hp, maxHp }
    players: new Map(), // clientId -> playerState
    sockets: new Map(), // clientId -> ws
  };
  rooms.set(id, room);
  return room;
}

// Salas oficiales iniciales para que siempre aparezcan activas
createRoomRecord({
  id: 'sala_central_16',
  name: 'Sala #01 · Ciudad Central (16J)',
  mode: 'ciudad',
  mapId: 'justice_city',
  maxPlayers: 16,
  isDefault: true,
});
createRoomRecord({
  id: 'sala_atraco_16',
  name: 'Sala #02 · Gran Atraco Banco',
  mode: 'atraco',
  mapId: 'justice_city',
  maxPlayers: 16,
  isDefault: true,
});
createRoomRecord({
  id: 'sala_botin_12',
  name: 'Sala #03 · Distrito Botín',
  mode: 'botin',
  mapId: 'justice_city',
  maxPlayers: 12,
  isDefault: true,
});
createRoomRecord({
  id: 'sala_ciudadela_8',
  name: 'Sala #04 · Ciudadela 4v4',
  mode: 'atraco',
  mapId: 'dust_citadel',
  maxPlayers: 8,
  isDefault: true,
});

function summarizeRoom(room) {
  return {
    id: room.id,
    name: room.name,
    mode: room.mode,
    mapId: room.mapId,
    maxPlayers: room.maxPlayers,
    activePlayers: room.players.size,
    ctScore: room.ctScore,
    tScore: room.tScore,
    hostType: 'render_multiplayer',
  };
}

async function syncRoomsToSupabase() {
  if (!supabaseAdmin) return;
  try {
    const rows = Array.from(rooms.values()).map((r) => ({
      id: r.id,
      name: r.name,
      mode: r.mode,
      map_id: r.mapId,
      max_players: r.maxPlayers,
      active_players: r.players.size,
      status: r.players.size > 0 ? 'in_progress' : 'open',
      region: 'render',
      updated_at: new Date().toISOString(),
    }));
    if (rows.length > 0) {
      await supabaseAdmin.from('game_rooms').upsert(rows, { onConflict: 'id' });
    }
  } catch (err) {
    console.warn('[Supabase] Error sincronizando game_rooms:', err?.message || err);
  }
}

// Borra una sala personalizada y su fila en Supabase (las oficiales nunca se tocan)
function deleteRoom(roomId) {
  const room = rooms.get(roomId);
  if (!room || room.isDefault) return false;
  rooms.delete(roomId);
  if (supabaseAdmin) {
    supabaseAdmin
      .from('game_rooms')
      .delete()
      .eq('id', roomId)
      .then(({ error }) => {
        if (error) console.warn('[Supabase] Error borrando game_rooms:', error.message);
      });
  }
  return true;
}

function getBearerToken(req) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token || null;
}

async function verifyBearerUser(req) {
  if (!supabaseAdmin) return null;
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data?.user) return null;
  return data.user;
}

// Health check para Render
app.get('/health', (_req, res) => {
  let totalPlayers = 0;
  for (const r of rooms.values()) totalPlayers += r.players.size;
  res.json({
    ok: true,
    service: 'justice-rivals-multiplayer',
    rooms: rooms.size,
    onlinePlayers: totalPlayers,
    supabaseConnected: Boolean(supabaseAdmin),
    uptimeSec: Math.round(process.uptime()),
  });
});

app.get('/api/rooms', (_req, res) => {
  res.json({
    rooms: Array.from(rooms.values()).map(summarizeRoom),
  });
});

app.post('/api/rooms', async (req, res) => {
  try {
    const ip = req.ip || 'unknown';
    if (!rateLimit(`rooms:${ip}`, ROOM_CREATE_LIMIT, ROOM_CREATE_WINDOW_MS)) {
      return res.status(429).json({ error: 'Demasiadas salas creadas. Inténtalo más tarde.' });
    }
    let customRooms = 0;
    for (const r of rooms.values()) if (!r.isDefault) customRooms += 1;
    if (customRooms >= MAX_CUSTOM_ROOMS) {
      return res.status(429).json({ error: 'Límite de salas alcanzado. Espera a que se liberen.' });
    }

    const body = req.body || {};
    const mode = VALID_MODES.has(body.mode) ? body.mode : 'ciudad';
    const mapId = VALID_MAPS.has(body.mapId) ? body.mapId : 'justice_city';
    const maxPlayers = VALID_CAPACITIES.has(Number(body.maxPlayers)) ? Number(body.maxPlayers) : 16;
    const rawBp = body.customBlueprint;
    const validBp =
      mapId === 'custom' &&
      rawBp &&
      typeof rawBp === 'object' &&
      Array.isArray(rawBp.objects) &&
      rawBp.objects.length <= 800
        ? {
            name: sanitizeText(rawBp.name, 48, 'Mapa Personalizado'),
            theme: rawBp.theme === 'cyber' ? 'cyber' : 'dust',
            floorMaterial: typeof rawBp.floorMaterial === 'string' ? sanitizeText(rawBp.floorMaterial, 24, '') : undefined,
            arenaBounds: clampNum(rawBp.arenaBounds, 32, 320, 250),
            objects: rawBp.objects,
          }
        : null;
    const roomId = `sala_${crypto.randomBytes(4).toString('hex')}`;
    const room = createRoomRecord({
      id: roomId,
      name: body.name || `Sala ${mode.toUpperCase()} (${maxPlayers}J)`,
      mode,
      mapId,
      maxPlayers,
      isDefault: false,
      customBlueprint: validBp,
    });
    void syncRoomsToSupabase();
    res.status(201).json({ room: summarizeRoom(room) });
  } catch (err) {
    res.status(400).json({ error: err?.message || 'No se pudo crear la sala' });
  }
});

app.get('/api/clans', async (_req, res) => {
  if (!supabaseAdmin) {
    return res.json({ clans: [], source: 'offline' });
  }
  const { data, error } = await supabaseAdmin
    .from('clans')
    .select('*')
    .order('bank_cash', { ascending: false })
    .limit(50);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ clans: data || [], source: 'supabase' });
});

app.get('/api/leaderboard', async (_req, res) => {
  if (!supabaseAdmin) {
    return res.json({ players: [], source: 'offline' });
  }
  const { data, error } = await supabaseAdmin
    .from('profiles')
    .select('id, username, display_name, level, best_score, kills, deaths, wins, active_clan_id')
    .order('best_score', { ascending: false })
    .limit(50);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ players: data || [], source: 'supabase' });
});

app.get('/api/maps', async (_req, res) => {
  if (!supabaseAdmin) {
    return res.json({ maps: [], source: 'offline' });
  }
  const { data, error } = await supabaseAdmin
    .from('custom_maps')
    .select('id, name, theme, floor_material, arena_bounds, objects, plays_count, likes_count, updated_at')
    .eq('is_public', true)
    .order('plays_count', { ascending: false })
    .limit(30);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ maps: data || [], source: 'supabase' });
});

app.get('/api/me', async (req, res) => {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });
  const { data, error } = await supabaseAdmin
    .from('profiles')
    .select('*, clan:clans(*)')
    .eq('id', user.id)
    .single();
  if (error) return res.status(404).json({ error: 'Perfil no encontrado' });
  // isAdmin: el cliente solo muestra el Editor de Mapas 3D a administradores
  return res.json({ profile: data, isAdmin: Boolean(data?.is_admin) });
});

// ----------------------------------------------------------------------------
// CUENTAS: REGISTRO / LOGIN / PERFIL (la llave de servicio nunca sale al cliente)
// ----------------------------------------------------------------------------
async function profileInfo(userId) {
  const { data } = await supabaseAdmin
    .from('profiles')
    .select('id, username, display_name, level, cash, xp, kills, deaths, wins, is_admin, cosmetics, loadout, owned_weapons, active_clan_id, clan_role, clan:clans(id, name, tag, color, faction)')
    .eq('id', userId)
    .single();
  return { profile: data ?? null, isAdmin: Boolean(data?.is_admin) };
}

app.post('/api/auth/register', async (req, res) => {
  if (!supabaseAdmin) return res.status(503).json({ error: 'Supabase no configurado' });
  if (!rateLimit(`register:${req.ip || 'x'}`, 5, 60_000)) {
    return res.status(429).json({ error: 'Demasiados registros. Espera un minuto.' });
  }
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const displayName = sanitizeText(req.body?.displayName, 20, 'Operador');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return res.status(400).json({ error: 'Email inválido' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres' });
  }

  const { error: createErr } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { username: displayName, display_name: displayName },
  });
  if (createErr) return res.status(400).json({ error: createErr.message });

  const { data: signIn, error: signErr } = await supabaseAdmin.auth.signInWithPassword({ email, password });
  if (signErr || !signIn?.session) {
    return res.status(400).json({ error: signErr?.message || 'No se pudo iniciar sesión' });
  }
  const info = await profileInfo(signIn.user.id);
  res.status(201).json({
    accessToken: signIn.session.access_token,
    refreshToken: signIn.session.refresh_token,
    ...info,
  });
});

app.post('/api/auth/login', async (req, res) => {
  if (!supabaseAdmin) return res.status(503).json({ error: 'Supabase no configurado' });
  if (!rateLimit(`login:${req.ip || 'x'}`, 10, 60_000)) {
    return res.status(429).json({ error: 'Demasiados intentos. Espera un minuto.' });
  }
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!email || !password) return res.status(400).json({ error: 'Email y contraseña obligatorios' });

  const { data: signIn, error } = await supabaseAdmin.auth.signInWithPassword({ email, password });
  if (error || !signIn?.session) {
    return res.status(401).json({ error: 'Email o contraseña incorrectos' });
  }
  const info = await profileInfo(signIn.user.id);
  res.json({
    accessToken: signIn.session.access_token,
    refreshToken: signIn.session.refresh_token,
    ...info,
  });
});

// Renueva un token caducado con el refresh token guardado en el cliente
app.post('/api/auth/refresh', async (req, res) => {
  if (!supabaseAdmin) return res.status(503).json({ error: 'Supabase no configurado' });
  const refreshToken = String(req.body?.refreshToken || '');
  if (!refreshToken) return res.status(400).json({ error: 'Falta refreshToken' });

  const { data, error } = await supabaseAdmin.auth.refreshSession({ refresh_token: refreshToken });
  if (error || !data?.session?.access_token) {
    return res.status(401).json({ error: 'Sesión vencida, vuelve a entrar' });
  }

  const info = await profileInfo(data.user.id);
  res.json({
    accessToken: data.session.access_token,
    refreshToken: data.session.refresh_token,
    ...info,
  });
});

app.patch('/api/profile', async (req, res) => {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });

  const body = req.body || {};
  const patch = {};
  if (typeof body.displayName === 'string') {
    patch.display_name = sanitizeText(body.displayName, 20, 'Operador');
  }
  if (body.cosmetics && typeof body.cosmetics === 'object') {
    const c = body.cosmetics;
    // Formato nuevo: una skin por bando { ct, t }
    if (c.ct || c.t) {
      patch.cosmetics = {
        ct: sanitizeCosmetics(c.ct, 'ct', false),
        t: sanitizeCosmetics(c.t, 't', false),
      };
    } else {
      // Compatibilidad con perfiles antiguos de skin plana
      patch.cosmetics = sanitizeCosmetics(c, 'ct', false);
    }
  }
  if (body.loadout && typeof body.loadout === 'object') {
    const pick = (id) => (VALID_WEAPONS.has(id) ? id : null);
    const primary = pick(body.loadout.primary);
    const secondary = pick(body.loadout.secondary);
    const melee = pick(body.loadout.melee);
    patch.loadout = {
      primary: primary || 'rifle',
      secondary: secondary || 'usp',
      melee: melee || 'combat_knife',
    };
  }

  if (Object.keys(patch).length === 0) {
    return res.status(400).json({ error: 'Nada que actualizar' });
  }

  const { error } = await supabaseAdmin.from('profiles').update(patch).eq('id', user.id);
  if (error) return res.status(400).json({ error: error.message });

  const info = await profileInfo(user.id);
  res.json(info);
});

// ----------------------------------------------------------------------------
// CLANES: INVITACIONES (no hay lista pública para unirse)
// ----------------------------------------------------------------------------
app.get('/api/clans/invites', async (req, res) => {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });
  if (!supabaseAdmin) return res.json({ invites: [] });

  const { data, error } = await supabaseAdmin
    .from('clan_invites')
    .select('id, clan_id, status, created_at, clan:clans(id, name, tag, color, faction)')
    .eq('user_id', user.id)
    .eq('status', 'pending')
    .order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ invites: data || [] });
});

async function resolveClanInvite(req, res, rpcName) {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });
  const token = getBearerToken(req);
  const inviteId = String(req.body?.inviteId || '');
  if (!inviteId) return res.status(400).json({ error: 'Invitación no indicada' });

  // Cliente con el JWT del jugador: las RPC usan auth.uid() para validar dueño
  const userClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await userClient.rpc(rpcName, { p_invite_id: inviteId });
  if (error) return res.status(400).json({ error: error.message });
  const info = await profileInfo(user.id);
  return res.json(info);
}

app.post('/api/clans/invites/accept', (req, res) => resolveClanInvite(req, res, 'accept_clan_invite'));
app.post('/api/clans/invites/decline', (req, res) => resolveClanInvite(req, res, 'decline_clan_invite'));

// ----------------------------------------------------------------------------
// CLANES: CREAR + MIEMBROS
// ----------------------------------------------------------------------------
app.post('/api/clans', async (req, res) => {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });
  if (!rateLimit(`createclan:${user.id}`, 3, 60_000)) {
    return res.status(429).json({ error: 'Espera un momento antes de crear otro clan' });
  }

  const captcha = verifyClanCaptcha(req.body?.captchaId, req.body?.captchaAnswer);
  if (!captcha.ok) {
    return res.status(400).json({ error: captcha.error, captcha: true });
  }

  const name = sanitizeText(req.body?.name, 32, '').trim();
  const tag = String(req.body?.tag || '').toUpperCase().trim();
  const color = /^#[0-9A-Fa-f]{6}$/.test(String(req.body?.color || ''))
    ? String(req.body.color).toUpperCase()
    : '#38BDF8';
  const faction = ['any', 'ct', 't'].includes(req.body?.faction) ? req.body.faction : 'any';

  if (name.length < 2) return res.status(400).json({ error: 'El nombre necesita al menos 2 letras' });
  if (!/^[A-Z0-9]{2,4}$/.test(tag)) {
    return res.status(400).json({ error: 'La etiqueta debe tener 2-4 letras o números' });
  }

  const { data: prof } = await supabaseAdmin
    .from('profiles')
    .select('active_clan_id')
    .eq('id', user.id)
    .single();
  if (prof?.active_clan_id) {
    return res.status(400).json({ error: 'Ya estás en un clan: sal del actual antes de crear otro' });
  }

  const { data: taken } = await supabaseAdmin.from('clans').select('id').eq('tag', tag).maybeSingle();
  if (taken) return res.status(400).json({ error: 'Esa etiqueta ya está en uso' });

  const { data: clan, error } = await supabaseAdmin
    .from('clans')
    .insert({ name, tag, color, faction, owner_id: user.id, members_count: 1, bank_cash: 5000 })
    .select('id, name, tag, color, faction')
    .single();
  if (error) return res.status(400).json({ error: error.message });

  await supabaseAdmin.from('clan_members').insert({ clan_id: clan.id, user_id: user.id, role: 'leader' });
  await supabaseAdmin
    .from('profiles')
    .update({ active_clan_id: clan.id, clan_role: 'leader' })
    .eq('id', user.id);

  const info = await profileInfo(user.id);
  res.status(201).json({ clan, ...info });
});

app.get('/api/clans/members', async (req, res) => {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });

  const { data: prof } = await supabaseAdmin
    .from('profiles')
    .select('active_clan_id, clan_role')
    .eq('id', user.id)
    .single();
  if (!prof?.active_clan_id) {
    return res.json({ members: [], clan: null, me: { role: null } });
  }

  const { data: clan } = await supabaseAdmin
    .from('clans')
    .select('id, name, tag, color, faction, members_count, bank_cash')
    .eq('id', prof.active_clan_id)
    .maybeSingle();

  const { data: rows } = await supabaseAdmin
    .from('clan_members')
    .select('role, joined_at, contributed_cash, user_id')
    .eq('clan_id', prof.active_clan_id)
    .order('joined_at', { ascending: true });

  const ids = (rows || []).map((r) => r.user_id);
  const { data: profs } = ids.length
    ? await supabaseAdmin.from('profiles').select('id, username, display_name, level, wins').in('id', ids)
    : { data: [] };
  const byId = new Map((profs || []).map((p) => [p.id, p]));

  res.json({
    clan: clan || null,
    me: { userId: user.id, role: prof.clan_role || 'member' },
    members: (rows || []).map((r) => ({
      userId: r.user_id,
      role: r.role,
      joinedAt: r.joined_at,
      contributed: Number(r.contributed_cash || 0),
      isMe: r.user_id === user.id,
      name: byId.get(r.user_id)?.display_name || byId.get(r.user_id)?.username || 'Operador',
      level: byId.get(r.user_id)?.level ?? 1,
      wins: byId.get(r.user_id)?.wins ?? 0,
    })),
  });
});

// ----------------------------------------------------------------------------
// CLANES: CAPTCHA DE CREACIÓN
// ----------------------------------------------------------------------------
const clanCaptchas = new Map(); // id -> { code, expires, tries }
const CAPTCHA_TTL_MS = 5 * 60_000;
const CAPTCHA_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function purgeCaptchas() {
  const now = Date.now();
  for (const [id, item] of clanCaptchas) {
    if (item.expires <= now) clanCaptchas.delete(id);
  }
}

function captchaSvg(code) {
  const chars = code
    .split('')
    .map((ch, i) => {
      const x = 16 + i * 26;
      const y = 34 + (i % 2 === 0 ? 2 : -2);
      const rot = (Math.random() * 18 - 9).toFixed(1);
      return `<text x="${x}" y="${y}" transform="rotate(${rot} ${x} 28)" fill="#E2E8F0" font-size="23" font-family="monospace" font-weight="700">${ch}</text>`;
    })
    .join('');
  const noise = Array.from({ length: 4 }, () => {
    const y1 = Math.floor(Math.random() * 52);
    const y2 = Math.floor(Math.random() * 52);
    const color = Math.random() > 0.5 ? '#38BDF8' : '#F43F5E';
    return `<line x1="0" y1="${y1}" x2="160" y2="${y2}" stroke="${color}" stroke-opacity="0.35" stroke-width="1.2"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="52" viewBox="0 0 160 52"><rect width="160" height="52" fill="#0b1018"/>${noise}${chars}</svg>`;
}

app.get('/api/clans/captcha', (req, res) => {
  purgeCaptchas();
  if (clanCaptchas.size > 2000) clanCaptchas.clear();
  const id = `cap_${Math.random().toString(36).slice(2, 12)}`;
  let code = '';
  for (let i = 0; i < 5; i++) {
    code += CAPTCHA_ALPHABET[Math.floor(Math.random() * CAPTCHA_ALPHABET.length)];
  }
  clanCaptchas.set(id, { code, expires: Date.now() + CAPTCHA_TTL_MS, tries: 0 });
  res.json({ id, svg: captchaSvg(code), expiresIn: CAPTCHA_TTL_MS / 1000 });
});

function verifyClanCaptcha(id, answer) {
  purgeCaptchas();
  const item = typeof id === 'string' ? clanCaptchas.get(id) : null;
  if (!item) return { ok: false, error: 'El captcha caducó: pide uno nuevo' };
  item.tries += 1;
  const normalized = String(answer || '').trim().toUpperCase();
  if (item.code !== normalized) {
    if (item.tries >= 4) clanCaptchas.delete(id);
    return { ok: false, error: 'El captcha no coincide: inténtalo otra vez' };
  }
  clanCaptchas.delete(id);
  return { ok: true };
}

// ----------------------------------------------------------------------------
// CLANES: ADMINISTRACIÓN (editar, expulsar, roles, transferir, disolver, salir)
// ----------------------------------------------------------------------------
async function currentClanMembership(userId) {
  const { data } = await supabaseAdmin
    .from('clan_members')
    .select('clan_id, role')
    .eq('user_id', userId)
    .maybeSingle();
  return { clanId: data?.clan_id || null, role: data?.role || null };
}

async function clearMemberProfile(userId) {
  await supabaseAdmin
    .from('profiles')
    .update({ active_clan_id: null, clan_role: null })
    .eq('id', userId);
}

app.patch('/api/clans', async (req, res) => {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });

  const membership = await currentClanMembership(user.id);
  if (!membership.clanId) return res.status(400).json({ error: 'No estás en ningún clan' });
  if (membership.role !== 'leader') {
    return res.status(403).json({ error: 'Solo el líder puede editar el clan' });
  }

  const patch = {};
  const name = sanitizeText(req.body?.name, 32, '').trim();
  if (name) {
    if (name.length < 2) return res.status(400).json({ error: 'El nombre necesita al menos 2 letras' });
    patch.name = name;
  }
  if (/^#[0-9A-Fa-f]{6}$/.test(String(req.body?.color || ''))) {
    patch.color = String(req.body.color).toUpperCase();
  }
  const tag = String(req.body?.tag || '').toUpperCase().trim();
  if (tag) {
    if (!/^[A-Z0-9]{2,4}$/.test(tag)) {
      return res.status(400).json({ error: 'La etiqueta debe tener 2-4 letras o números' });
    }
    const { data: taken } = await supabaseAdmin
      .from('clans')
      .select('id')
      .eq('tag', tag)
      .neq('id', membership.clanId)
      .maybeSingle();
    if (taken) return res.status(400).json({ error: 'Esa etiqueta ya está en uso' });
    patch.tag = tag;
  }

  if (Object.keys(patch).length === 0) {
    return res.status(400).json({ error: 'Nada que actualizar' });
  }

  const { data: clan, error } = await supabaseAdmin
    .from('clans')
    .update(patch)
    .eq('id', membership.clanId)
    .select('id, name, tag, color, faction')
    .single();
  if (error) return res.status(400).json({ error: error.message });
  res.json({ clan });
});

app.post('/api/clans/kick', async (req, res) => {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });

  const membership = await currentClanMembership(user.id);
  if (!membership.clanId) return res.status(400).json({ error: 'No estás en ningún clan' });
  if (membership.role !== 'leader' && membership.role !== 'officer') {
    return res.status(403).json({ error: 'Solo el líder o los oficiales pueden expulsar' });
  }

  const targetId = String(req.body?.userId || '');
  if (!targetId || targetId === user.id) {
    return res.status(400).json({ error: 'No puedes expulsarte a ti mismo' });
  }

  const { data: target } = await supabaseAdmin
    .from('clan_members')
    .select('role')
    .eq('clan_id', membership.clanId)
    .eq('user_id', targetId)
    .maybeSingle();
  if (!target) return res.status(404).json({ error: 'Ese jugador no está en el clan' });
  if (target.role === 'leader') return res.status(403).json({ error: 'No puedes expulsar al líder' });
  if (membership.role === 'officer' && target.role === 'officer') {
    return res.status(403).json({ error: 'Un oficial no puede expulsar a otro oficial' });
  }

  await supabaseAdmin
    .from('clan_members')
    .delete()
    .eq('clan_id', membership.clanId)
    .eq('user_id', targetId);
  await clearMemberProfile(targetId);

  const { count } = await supabaseAdmin
    .from('clan_members')
    .select('*', { count: 'exact', head: true })
    .eq('clan_id', membership.clanId);
  await supabaseAdmin.from('clans').update({ members_count: count || 0 }).eq('id', membership.clanId);

  res.json({ ok: true });
});

app.post('/api/clans/role', async (req, res) => {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });

  const membership = await currentClanMembership(user.id);
  if (membership.role !== 'leader') {
    return res.status(403).json({ error: 'Solo el líder puede cambiar roles' });
  }

  const targetId = String(req.body?.userId || '');
  const role = req.body?.role === 'officer' ? 'officer' : 'member';
  if (!targetId || targetId === user.id) {
    return res.status(400).json({ error: 'Elige a otro miembro' });
  }

  const { data: target } = await supabaseAdmin
    .from('clan_members')
    .select('role')
    .eq('clan_id', membership.clanId)
    .eq('user_id', targetId)
    .maybeSingle();
  if (!target) return res.status(404).json({ error: 'Ese jugador no está en el clan' });
  if (target.role === 'leader') return res.status(400).json({ error: 'El líder no cambia de rol' });

  await supabaseAdmin
    .from('clan_members')
    .update({ role })
    .eq('clan_id', membership.clanId)
    .eq('user_id', targetId);
  await supabaseAdmin.from('profiles').update({ clan_role: role }).eq('id', targetId);

  res.json({ ok: true, role });
});

app.post('/api/clans/transfer', async (req, res) => {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });

  const membership = await currentClanMembership(user.id);
  if (membership.role !== 'leader') {
    return res.status(403).json({ error: 'Solo el líder puede transferir el clan' });
  }

  const targetId = String(req.body?.userId || '');
  if (!targetId || targetId === user.id) {
    return res.status(400).json({ error: 'Elige a otro miembro' });
  }

  const { data: target } = await supabaseAdmin
    .from('clan_members')
    .select('role')
    .eq('clan_id', membership.clanId)
    .eq('user_id', targetId)
    .maybeSingle();
  if (!target) return res.status(404).json({ error: 'Ese jugador no está en el clan' });

  await supabaseAdmin
    .from('clan_members')
    .update({ role: 'officer' })
    .eq('clan_id', membership.clanId)
    .eq('user_id', user.id);
  await supabaseAdmin
    .from('clan_members')
    .update({ role: 'leader' })
    .eq('clan_id', membership.clanId)
    .eq('user_id', targetId);
  await supabaseAdmin.from('profiles').update({ clan_role: 'officer' }).eq('id', user.id);
  await supabaseAdmin.from('profiles').update({ clan_role: 'leader' }).eq('id', targetId);
  await supabaseAdmin
    .from('clans')
    .update({ owner_id: targetId })
    .eq('id', membership.clanId);

  res.json({ ok: true });
});

app.post('/api/clans/leave', async (req, res) => {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });

  const membership = await currentClanMembership(user.id);
  if (!membership.clanId) return res.status(400).json({ error: 'No estás en ningún clan' });
  if (membership.role === 'leader') {
    return res.status(400).json({
      error: 'Eres el líder: transfiere el clan o disuélvelo para salir',
    });
  }

  await supabaseAdmin
    .from('clan_members')
    .delete()
    .eq('clan_id', membership.clanId)
    .eq('user_id', user.id);
  await clearMemberProfile(user.id);

  const { count } = await supabaseAdmin
    .from('clan_members')
    .select('*', { count: 'exact', head: true })
    .eq('clan_id', membership.clanId);
  await supabaseAdmin.from('clans').update({ members_count: count || 0 }).eq('id', membership.clanId);

  res.json({ ok: true });
});

app.delete('/api/clans', async (req, res) => {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });

  const membership = await currentClanMembership(user.id);
  if (!membership.clanId) return res.status(400).json({ error: 'No estás en ningún clan' });
  if (membership.role !== 'leader') {
    return res.status(403).json({ error: 'Solo el líder puede disolver el clan' });
  }

  const clanId = membership.clanId;
  const { data: rows } = await supabaseAdmin
    .from('clan_members')
    .select('user_id')
    .eq('clan_id', clanId);
  await supabaseAdmin.from('clan_members').delete().eq('clan_id', clanId);
  await supabaseAdmin.from('clans').delete().eq('id', clanId);
  for (const row of rows || []) {
    await clearMemberProfile(row.user_id);
  }

  res.json({ ok: true });
});

// ----------------------------------------------------------------------------
// AMIGOS
// ----------------------------------------------------------------------------
async function publicProfilesByIds(ids) {
  if (!ids.length) return new Map();
  const { data } = await supabaseAdmin
    .from('profiles')
    .select('id, username, display_name, level')
    .in('id', ids);
  return new Map((data || []).map((p) => [p.id, p]));
}

app.get('/api/friends', async (req, res) => {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });

  const { data: rows } = await supabaseAdmin
    .from('friendships')
    .select('id, requester, addressee, status, created_at')
    .or(`requester.eq.${user.id},addressee.eq.${user.id}`)
    .order('created_at', { ascending: false });

  const ids = [...new Set((rows || []).flatMap((r) => [r.requester, r.addressee]))].filter(
    (id) => id !== user.id
  );
  const byId = await publicProfilesByIds(ids);

  const friends = (rows || []).map((r) => {
    const incoming = r.addressee === user.id;
    const otherId = incoming ? r.requester : r.addressee;
    const p = byId.get(otherId);
    return {
      id: r.id,
      status: r.status,
      direction: incoming ? 'in' : 'out',
      name: p?.display_name || p?.username || 'Operador',
      level: p?.level ?? 1,
    };
  });

  res.json({
    friends: friends.filter((f) => f.status === 'accepted'),
    incoming: friends.filter((f) => f.status === 'pending' && f.direction === 'in'),
    outgoing: friends.filter((f) => f.status === 'pending' && f.direction === 'out'),
  });
});

app.post('/api/friends', async (req, res) => {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });
  if (!rateLimit(`friend:${user.id}`, 12, 60_000)) {
    return res.status(429).json({ error: 'Demasiadas solicitudes, espera un minuto' });
  }

  const needle = sanitizeText(req.body?.username, 32, '').trim();
  if (needle.length < 2) return res.status(400).json({ error: 'Escribe un usuario' });

  const { data: target } = await supabaseAdmin
    .from('profiles')
    .select('id, display_name, username')
    .or(`username.ilike.%${needle}%,display_name.ilike.%${needle}%`)
    .limit(1)
    .maybeSingle();
  if (!target) return res.status(404).json({ error: 'No existe ese jugador' });
  if (target.id === user.id) return res.status(400).json({ error: 'No puedes añadirte a ti mismo' });

  const { data: mine, error } = await supabaseAdmin
    .from('friendships')
    .upsert(
      { requester: user.id, addressee: target.id, status: 'pending', updated_at: new Date().toISOString() },
      { onConflict: 'requester,addressee' }
    )
    .select('id')
    .single();
  if (error) return res.status(400).json({ error: error.message });

  res.status(201).json({ id: mine?.id, name: target.display_name || target.username });
});

app.post('/api/friends/respond', async (req, res) => {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });

  const id = String(req.body?.id || '');
  const accept = Boolean(req.body?.accept);
  if (!id) return res.status(400).json({ error: 'Falta la solicitud' });

  const { data: row } = await supabaseAdmin
    .from('friendships')
    .select('id, addressee, status')
    .eq('id', id)
    .maybeSingle();
  if (!row || row.addressee !== user.id) {
    return res.status(404).json({ error: 'Solicitud no encontrada' });
  }

  if (!accept) {
    const { error } = await supabaseAdmin.from('friendships').delete().eq('id', id);
    if (error) return res.status(400).json({ error: error.message });
    return res.json({ ok: true });
  }

  const { error } = await supabaseAdmin
    .from('friendships')
    .update({ status: 'accepted', updated_at: new Date().toISOString() })
    .eq('id', id);
  if (error) return res.status(400).json({ error: error.message });
  res.json({ ok: true });
});

app.delete('/api/friends/:id', async (req, res) => {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });

  const { data: row } = await supabaseAdmin
    .from('friendships')
    .select('id, requester, addressee')
    .eq('id', req.params.id)
    .maybeSingle();
  if (!row || (row.requester !== user.id && row.addressee !== user.id)) {
    return res.status(404).json({ error: 'Amistad no encontrada' });
  }

  const { error } = await supabaseAdmin.from('friendships').delete().eq('id', row.id);
  if (error) return res.status(400).json({ error: error.message });
  res.json({ ok: true });
});

// ----------------------------------------------------------------------------
// CHAT: GLOBAL Y DE CLAN
// ----------------------------------------------------------------------------
app.get('/api/chat', async (req, res) => {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });

  const scope = req.query.scope === 'clan' ? 'clan' : 'global';
  const limit = Math.max(10, Math.min(100, Number(req.query.limit) || 50));

  let query = supabaseAdmin
    .from('chat_messages')
    .select('id, scope, author_name, body, created_at')
    .eq('scope', scope)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (scope === 'clan') {
    const { data: prof } = await supabaseAdmin
      .from('profiles')
      .select('active_clan_id')
      .eq('id', user.id)
      .single();
    if (!prof?.active_clan_id) return res.json({ messages: [] });
    query = query.eq('clan_id', prof.active_clan_id);
  }

  const { data, error } = await query;
  if (error) return res.status(400).json({ error: error.message });
  res.json({ messages: (data || []).slice().reverse() });
});

app.post('/api/chat', async (req, res) => {
  const user = await verifyBearerUser(req);
  if (!user) return res.status(401).json({ error: 'Token inválido o no autenticado' });
  if (!rateLimit(`chat:${user.id}`, 20, 60_000)) {
    return res.status(429).json({ error: 'Escribes muy rápido, espera unos segundos' });
  }

  const body = sanitizeText(req.body?.body, 200, '').trim();
  if (!body) return res.status(400).json({ error: 'Mensaje vacío' });
  const scope = req.body?.scope === 'clan' ? 'clan' : 'global';

  const { data: prof } = await supabaseAdmin
    .from('profiles')
    .select('display_name, username, active_clan_id')
    .eq('id', user.id)
    .single();

  let clanId = null;
  if (scope === 'clan') {
    if (!prof?.active_clan_id) return res.status(400).json({ error: 'No estás en ningún clan' });
    clanId = prof.active_clan_id;
  }

  const { data, error } = await supabaseAdmin
    .from('chat_messages')
    .insert({
      scope,
      clan_id: clanId,
      author_id: user.id,
      author_name: prof?.display_name || prof?.username || 'Operador',
      body,
    })
    .select('id, scope, author_name, body, created_at')
    .single();
  if (error) return res.status(400).json({ error: error.message });
  res.status(201).json({ message: data });
});

// ----------------------------------------------------------------------------
// WEBSOCKET MULTIJUGADOR AUTORITATIVO
// ----------------------------------------------------------------------------
const server = http.createServer(app);
const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: 64 * 1024,
});

function sendTo(ws, payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastRoom(room, payload, excludeId = null) {
  const raw = JSON.stringify(payload);
  for (const [cid, sock] of room.sockets.entries()) {
    if (cid === excludeId) continue;
    if (sock.readyState === WebSocket.OPEN) {
      sock.send(raw);
    }
  }
}

function pickBalancedTeam(room, requestedTeam) {
  let ctCount = 0;
  let tCount = 0;
  for (const p of room.players.values()) {
    if (p.team === 'ct') ctCount += 1;
    else tCount += 1;
  }
  if (requestedTeam === 'ct' && ctCount <= tCount + 1) return 'ct';
  if (requestedTeam === 't' && tCount <= ctCount + 1) return 't';
  return ctCount <= tCount ? 'ct' : 't';
}

function getSpawnForTeam(room, team) {
  if (room.mapId === 'justice_city') {
    const spread = (Math.random() - 0.5) * 28;
    return team === 'ct'
      ? { x: spread, y: 0, z: -178, yaw: Math.PI }
      : { x: spread, y: 0, z: 178, yaw: 0 };
  }
  const spread = (Math.random() - 0.5) * 14;
  return team === 'ct'
    ? { x: spread, y: 0, z: -42, yaw: Math.PI }
    : { x: spread, y: 0, z: 42, yaw: 0 };
}

async function persistKillOrMatchStat(player, won) {
  if (!supabaseAdmin || !player.userId) return;
  try {
    await supabaseAdmin.rpc('record_player_match', {
      p_user_id: player.userId,
      p_kills: player.kills,
      p_deaths: player.deaths,
      p_headshots: player.headshots,
      p_score: player.score,
      p_cash_earned: player.heistCash,
      p_won: Boolean(won),
      p_heists: player.heistsCompleted,
    });
  } catch (err) {
    console.warn('[Supabase] Error guardando progreso del jugador:', err?.message || err);
  }
}

function detachPlayerFromAnyVehicle(room, clientId) {
  for (const veh of room.vehicles.values()) {
    if (veh.driverId === clientId) {
      veh.driverId = null;
      broadcastRoom(room, {
        type: 'vehicle_seat',
        vehicleId: veh.id,
        driverId: null,
      });
    }
  }
}

wss.on('connection', (ws, req) => {
  // Validar Origin en upgrade WS si ALLOWED_ORIGINS está configurado
  const origin = req.headers.origin;
  if (!isOriginAllowed(origin)) {
    ws.close(1008, 'Origen no permitido');
    return;
  }

  const clientId = `p_${crypto.randomBytes(6).toString('hex')}`;
  let currentRoomId = null;
  let isAlive = true;

  ws.on('pong', () => {
    isAlive = true;
  });

  const handleMessage = async (rawBuf) => {
    let msg;
    try {
      msg = JSON.parse(rawBuf.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    // 1. UNIRSE A SALA
    if (msg.type === 'join_room') {
      if (!rateLimit(`join:${clientId}`, 10, 10_000)) {
        sendTo(ws, { type: 'error', code: 'RATE_LIMITED', message: 'Demasiadas solicitudes de sala.' });
        return;
      }
      const targetRoomId = typeof msg.roomId === 'string' && rooms.has(msg.roomId) ? msg.roomId : 'sala_central_16';
      const room = rooms.get(targetRoomId);
      if (!room) return;

      if (room.players.size >= room.maxPlayers) {
        sendTo(ws, { type: 'error', code: 'ROOM_FULL', message: 'La sala está llena (máx. jugadores).' });
        return;
      }

      // Verificar token JWT de Supabase si el cliente inició sesión
      let verifiedUserId = null;
      let profileName = null;
      let profileClanId = null;
      let profileClanTag = null;
      let profileIsAdmin = false;
      let profileSkin = null;
      if (supabaseAdmin && typeof msg.accessToken === 'string' && msg.accessToken.length > 20) {
        try {
          const { data } = await supabaseAdmin.auth.getUser(msg.accessToken);
          if (data?.user) {
            verifiedUserId = data.user.id;
            const { data: prof } = await supabaseAdmin
              .from('profiles')
              .select('display_name, active_clan_id, is_admin, cosmetics, clan:clans(tag)')
              .eq('id', verifiedUserId)
              .single();
            if (prof) {
              profileName = prof.display_name;
              profileClanId = prof.active_clan_id;
              profileClanTag = prof.clan?.tag || null;
              profileIsAdmin = Boolean(prof.is_admin);
              profileSkin = prof.cosmetics || null;
            }
          }
        } catch {
          // continúa como invitado si el token expiró
        }
      }

      if (currentRoomId && rooms.has(currentRoomId)) {
        const oldRoom = rooms.get(currentRoomId);
        detachPlayerFromAnyVehicle(oldRoom, clientId);
        oldRoom.players.delete(clientId);
        oldRoom.sockets.delete(clientId);
        broadcastRoom(oldRoom, { type: 'player_left', clientId });
      }

      currentRoomId = room.id;
      const team = pickBalancedTeam(room, msg.team);
      const sp = getSpawnForTeam(room, team);

      // La skin guardada en la cuenta manda sobre la que manda el cliente
      let joinCosmetics = msg.cosmetics;
      if (profileSkin && typeof profileSkin === 'object') {
        const teamSkin =
          profileSkin.ct || profileSkin.t ? profileSkin[team] ?? null : profileSkin;
        if (teamSkin) joinCosmetics = teamSkin;
      }
      const player = {
        clientId,
        userId: verifiedUserId,
        name: sanitizeText(profileName || msg.name, 22, `Jugador_${clientId.slice(-4)}`),
        clanId: profileClanId,
        clanTag: profileClanTag || sanitizeClanTag(msg.clanTag),
        team,
        criminalPhase: team === 'ct' ? 'civilian' : room.mode === 'ciudad' ? 'civilian' : 'robber',
        x: sp.x,
        y: sp.y,
        z: sp.z,
        yaw: sp.yaw,
        pitch: 0,
        anim: 'idle',
        weapon: VALID_WEAPONS.has(msg.weapon) ? msg.weapon : 'rifle',
        hp: 100,
        maxHp: 100,
        armor: 50,
        alive: true,
        kills: 0,
        deaths: 0,
        headshots: 0,
        score: 0,
        heistCash: 0,
        heistsCompleted: 0,
        vehicleId: null,
        cosmetics: sanitizeCosmetics(joinCosmetics, team),
        lastShotMs: 0,
        respawnAtMs: 0,
        nextHeistAtMs: 0,
        hitWindow: [],
      };

      room.players.set(clientId, player);
      room.sockets.set(clientId, ws);

      sendTo(ws, {
        type: 'room_joined',
        clientId,
        isAdmin: profileIsAdmin,
        room: summarizeRoom(room),
        customBlueprint: room.customBlueprint,
        self: toPublicPlayer(player),
        players: Array.from(room.players.values()).map(toPublicPlayer),
        vehicles: Array.from(room.vehicles.values()),
        bomb: room.bomb,
        ctf: room.ctf,
      });

      broadcastRoom(room, { type: 'player_joined', player: toPublicPlayer(player) }, clientId);
      void syncRoomsToSupabase();
      return;
    }

    if (!currentRoomId || !rooms.has(currentRoomId)) return;
    const room = rooms.get(currentRoomId);
    const player = room.players.get(clientId);
    if (!player) return;

    // 2. SINCRONIZACIÓN DE POSICIÓN / ANIMACIÓN / CONDUCCIÓN
    if (msg.type === 'state') {
      if (!rateLimit(`state:${clientId}`, STATE_MAX_PER_SEC, 1000)) return;
      player.x = clampNum(msg.x, -320, 320, player.x);
      player.y = clampNum(msg.y, -5, 240, player.y);
      player.z = clampNum(msg.z, -320, 320, player.z);
      player.yaw = clampNum(msg.yaw, -100000, 100000, player.yaw);
      player.pitch = clampNum(msg.pitch, -1.6, 1.6, player.pitch);
      player.anim = sanitizeText(msg.anim, 20, player.anim);
      if (VALID_WEAPONS.has(msg.weapon)) player.weapon = msg.weapon;
      if (msg.criminalPhase === 'civilian' || msg.criminalPhase === 'robber') {
        player.criminalPhase = msg.criminalPhase;
      }

      // Respaldo: el cliente dice en qué vehículo va, así los demás lo ven montado
      if (typeof msg.vehicleId === 'number' && Number.isInteger(msg.vehicleId)) {
        if (msg.vehicleId === -1) {
          if (player.vehicleId !== null) detachPlayerFromAnyVehicle(room, clientId);
        } else {
          let ownVeh = room.vehicles.get(msg.vehicleId);
          if (!ownVeh && msg.vehicle && typeof msg.vehicle === 'object') {
            ownVeh = {
              id: msg.vehicleId,
              kind: sanitizeText(msg.vehicle.kind, 24, 'police_car'),
              x: clampNum(msg.vehicle.x, -320, 320, player.x),
              y: clampNum(msg.vehicle.y, -5, 240, player.y),
              z: clampNum(msg.vehicle.z, -320, 320, player.z),
              yaw: clampNum(msg.vehicle.yaw, -100, 100, 0),
              pitch: 0,
              roll: 0,
              speed: 0,
              hp: 400,
              maxHp: 400,
              driverId: null,
              sirenActive: false,
            };
            room.vehicles.set(msg.vehicleId, ownVeh);
          }
          if (ownVeh && (!ownVeh.driverId || ownVeh.driverId === clientId)) {
            if (player.vehicleId !== msg.vehicleId) {
              detachPlayerFromAnyVehicle(room, clientId);
              ownVeh.driverId = clientId;
              player.vehicleId = msg.vehicleId;
              broadcastRoom(room, {
                type: 'vehicle_seat',
                vehicleId: msg.vehicleId,
                driverId: clientId,
                vehicle: ownVeh,
              });
            }
          }
        }
      }

      if (msg.vehicle && typeof msg.vehicle === 'object' && player.vehicleId !== null) {
        const veh = room.vehicles.get(player.vehicleId);
        if (veh && veh.driverId === clientId) {
          veh.x = clampNum(msg.vehicle.x, -320, 320, veh.x);
          veh.y = clampNum(msg.vehicle.y, -5, 240, veh.y);
          veh.z = clampNum(msg.vehicle.z, -320, 320, veh.z);
          veh.yaw = clampNum(msg.vehicle.yaw, -100, 100, veh.yaw);
          veh.pitch = clampNum(msg.vehicle.pitch, -1.5, 1.5, veh.pitch);
          veh.roll = clampNum(msg.vehicle.roll, -1.5, 1.5, veh.roll);
          veh.speed = clampNum(msg.vehicle.speed, -40, 95, veh.speed);
          veh.sirenActive = Boolean(msg.vehicle.sirenActive);
        }
      }
      return;
    }

    // 3. SUBIR / BAJAR DE VEHÍCULO CON BLOQUEO DE ASIENTO EN SERVIDOR
    if (msg.type === 'vehicle_enter') {
      const vid = Number(msg.vehicleId);
      if (!Number.isInteger(vid) || vid < 0 || vid > 500) return;
      let veh = room.vehicles.get(vid);
      if (!veh) {
        veh = {
          id: vid,
          kind: sanitizeText(msg.kind, 24, 'police_car'),
          x: clampNum(msg.x, -320, 320, player.x),
          y: clampNum(msg.y, -5, 240, player.y),
          z: clampNum(msg.z, -320, 320, player.z),
          yaw: clampNum(msg.yaw, -100, 100, 0),
          pitch: 0,
          roll: 0,
          speed: 0,
          hp: 400,
          maxHp: 400,
          driverId: null,
          sirenActive: false,
        };
        room.vehicles.set(vid, veh);
      }
      if (veh.driverId && veh.driverId !== clientId) {
        sendTo(ws, { type: 'vehicle_denied', vehicleId: vid, reason: 'Asiento ocupado por otro jugador' });
        return;
      }
      detachPlayerFromAnyVehicle(room, clientId);
      veh.driverId = clientId;
      player.vehicleId = vid;
      broadcastRoom(room, { type: 'vehicle_seat', vehicleId: vid, driverId: clientId, vehicle: veh });
      return;
    }

    if (msg.type === 'vehicle_exit') {
      detachPlayerFromAnyVehicle(room, clientId);
      player.vehicleId = null;
      return;
    }

    // 4. DISPARO Y DAÑO AUTORITATIVO
    if (msg.type === 'shoot') {
      if (!player.alive) return;
      const now = Date.now();
      if (now - player.lastShotMs < 40) return; // antispam
      player.lastShotMs = now;
      broadcastRoom(
        room,
        {
          type: 'remote_shot',
          clientId,
          weapon: player.weapon,
          origin: msg.origin,
          dir: msg.dir,
        },
        clientId
      );
      return;
    }

    if (msg.type === 'hit_player') {
      if (!player.alive) return;
      const targetId = typeof msg.targetId === 'string' ? msg.targetId : '';
      const target = room.players.get(targetId);
      if (!target || !target.alive || target.clientId === clientId) return;
      if (target.team === player.team && room.mode !== 'ciudad') return;

      // Anticheat: cadencia de impactos, rango real y tope de impactos por segundo
      if (!rateLimit(`hit:${clientId}`, HIT_MAX_PER_WINDOW, HIT_WINDOW_MS)) return;
      const nowHit = Date.now();
      player.hitWindow = (player.hitWindow || []).filter((t) => nowHit - t < 1000);
      if (player.hitWindow.length >= MAX_HITS_PER_SEC) return;

      const dx = target.x - player.x;
      const dy = target.y - player.y;
      const dz = target.z - player.z;
      if (dx * dx + dy * dy + dz * dz > MAX_HIT_RANGE * MAX_HIT_RANGE) return;

      // El arma la decide el servidor: no se puede pegar daño de sniper con un cuchillo
      const weaponId = player.weapon;
      const maxAllowed = WEAPON_MAX_DAMAGE[weaponId] || 100;
      const dmg = clampNum(msg.damage, 1, maxAllowed, 20);
      const isHeadshot = Boolean(msg.isHeadshot);
      player.hitWindow.push(nowHit);

      let remaining = dmg;
      if (target.armor > 0) {
        const absorb = Math.min(target.armor, Math.round(dmg * 0.42));
        target.armor -= absorb;
        remaining -= absorb;
      }
      target.hp = Math.max(0, target.hp - remaining);

      broadcastRoom(room, {
        type: 'player_damaged',
        targetId: target.clientId,
        attackerId: clientId,
        hp: target.hp,
        armor: target.armor,
        isHeadshot,
      });

      if (target.hp <= 0) {
        target.alive = false;
        target.deaths += 1;
        target.respawnAtMs = Date.now() + 4500;
        detachPlayerFromAnyVehicle(room, target.clientId);
        target.vehicleId = null;

        player.kills += 1;
        if (isHeadshot) player.headshots += 1;
        player.score += isHeadshot ? 160 : 100;
        if (player.team === 'ct') room.ctScore += 1;
        else room.tScore += 1;

        broadcastRoom(room, {
          type: 'player_killed',
          killerId: clientId,
          killerName: player.name,
          killerTeam: player.team,
          killerClan: player.clanTag,
          victimId: target.clientId,
          victimName: target.name,
          victimTeam: target.team,
          victimClan: target.clanTag,
          weapon: weaponId,
          isHeadshot,
          ctScore: room.ctScore,
          tScore: room.tScore,
        });
      }
      return;
    }

    // 5. ATRACOS (HEIST SPOTS) Y BANCO DEL CLAN EN SUPABASE
    if (msg.type === 'heist_complete') {
      if (!player.alive) return;
      const heistId = sanitizeText(msg.heistId, 32, 'banco').toLowerCase().replace(/[^a-z0-9_]/g, '');
      if (heistId.length < 2) return;

      const now = Date.now();
      // Cooldown por punto Y por jugador: inventar IDs nuevos ya no salta el límite
      const roomReadyAt = room.heistCooldowns.get(heistId) || 0;
      const playerReadyAt = player.nextHeistAtMs || 0;
      const readyAt = Math.max(roomReadyAt, playerReadyAt);
      if (now < readyAt) {
        sendTo(ws, {
          type: 'heist_rejected',
          heistId,
          retryInSec: Math.max(1, Math.ceil((readyAt - now) / 1000)),
        });
        return;
      }

      const reward = clampNum(msg.reward, 300, MAX_HEIST_REWARD, 1500);
      room.heistCooldowns.set(heistId, now + HEIST_COOLDOWN_MS);
      player.nextHeistAtMs = now + PLAYER_HEIST_COOLDOWN_MS;
      player.criminalPhase = 'robber';
      player.heistCash += reward;
      player.heistsCompleted += 1;
      player.score += Math.round(reward * 0.25);

      let clanBankBalance = null;
      if (supabaseAdmin && player.clanId) {
        try {
          const clanCut = Math.round(reward * 0.25);
          const { data } = await supabaseAdmin.rpc('deposit_clan_cash', {
            p_clan_id: player.clanId,
            p_amount: clanCut,
            p_reason: `Atraco ${heistId}`,
            p_user_id: player.userId,
          });
          clanBankBalance = data;
        } catch (err) {
          console.warn('[Supabase] Error deposit_clan_cash:', err?.message || err);
        }
      }

      broadcastRoom(room, {
        type: 'heist_completed',
        heistId,
        byId: clientId,
        byName: player.name,
        reward,
        cooldownSec: 45,
        clanBankBalance,
      });
      return;
    }

    // 6. CAMBIO DE SKIN EN VIVO (se comparte con el resto de la sala)
    if (msg.type === 'set_cosmetics') {
      player.cosmetics = sanitizeCosmetics(msg.cosmetics, player.team);
      broadcastRoom(room, {
        type: 'player_cosmetics',
        clientId,
        cosmetics: player.cosmetics,
      });
      return;
    }

    // 7. INVITAR A UN CLAN DENTRO DE LA PARTIDA
    if (msg.type === 'clan_invite') {
      if (!supabaseAdmin || !player.clanId || !player.userId) {
        sendTo(ws, { type: 'clan_invite_failed', message: 'Necesitas iniciar sesión y pertenecer a un clan.' });
        return;
      }
      if (!rateLimit(`claninv:${clientId}`, 6, 60_000)) return;
      const target = room.players.get(String(msg.targetClientId || ''));
      if (!target || target.userId === player.userId) return;
      if (!target.userId) {
        sendTo(ws, { type: 'clan_invite_failed', message: 'Ese jugador no tiene cuenta iniciada.' });
        return;
      }
      const { data, error } = await supabaseAdmin.rpc('create_clan_invite', {
        p_clan_id: player.clanId,
        p_user_id: target.userId,
        p_invited_by: player.userId,
        p_match_ref: room.id,
      });
      if (error) {
        sendTo(ws, { type: 'clan_invite_failed', message: error.message });
        return;
      }
      sendTo(room.sockets.get(target.clientId), {
        type: 'clan_invited',
        inviteId: data?.id ?? null,
        clanId: player.clanId,
        clanTag: player.clanTag,
        fromName: player.name,
      });
      sendTo(ws, { type: 'clan_invite_sent', toName: target.name });
      return;
    }

    // 8. CHAT EN SALA
    if (msg.type === 'chat') {
      if (!rateLimit(`chat:${clientId}`, CHAT_MAX_IN_WINDOW, CHAT_WINDOW_MS)) return;
      const text = sanitizeText(msg.text, 140, '');
      if (!text) return;
      broadcastRoom(room, {
        type: 'chat',
        clientId,
        name: player.name,
        team: player.team,
        clanTag: player.clanTag,
        text,
      });
    }
  };

  // Cola serial por socket: evita carreras (p. ej. cobrar dos veces un atraco)
  let msgChain = Promise.resolve();
  ws.on('message', (rawBuf) => {
    msgChain = msgChain
      .then(() => handleMessage(rawBuf))
      .catch((err) => console.warn('[WS] Error procesando mensaje:', err?.message || err));
  });

  const heartbeat = setInterval(() => {
    if (!isAlive) {
      clearInterval(heartbeat);
      ws.terminate();
      return;
    }
    isAlive = false;
    ws.ping();
  }, 25_000);

  ws.on('close', () => {
    clearInterval(heartbeat);
    if (!currentRoomId || !rooms.has(currentRoomId)) return;
    const room = rooms.get(currentRoomId);
    const player = room.players.get(clientId);
    if (player) {
      void persistKillOrMatchStat(player, false);
    }
    detachPlayerFromAnyVehicle(room, clientId);
    room.players.delete(clientId);
    room.sockets.delete(clientId);
    broadcastRoom(room, { type: 'player_left', clientId });
    if (!room.isDefault && room.players.size === 0) {
      deleteRoom(room.id);
    }
    void syncRoomsToSupabase();
  });
});

// ----------------------------------------------------------------------------
// TICK DE ESTADO 20 Hz (50ms) Y RESPAWN EN SALAS ACTIVAS
// ----------------------------------------------------------------------------
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (room.players.size === 0) continue;

    for (const p of room.players.values()) {
      if (!p.alive && p.respawnAtMs > 0 && now >= p.respawnAtMs) {
        const sp = getSpawnForTeam(room, p.team);
        p.alive = true;
        p.hp = p.maxHp;
        p.armor = 50;
        p.x = sp.x;
        p.y = sp.y;
        p.z = sp.z;
        p.yaw = sp.yaw;
        p.respawnAtMs = 0;
        broadcastRoom(room, { type: 'player_respawned', player: toPublicPlayer(p) });
      }
    }

    const snapshotPlayers = Array.from(room.players.values()).map((p) => ({
      clientId: p.clientId,
      name: p.name,
      team: p.team,
      clanTag: p.clanTag,
      criminalPhase: p.criminalPhase,
      x: p.x,
      y: p.y,
      z: p.z,
      yaw: p.yaw,
      pitch: p.pitch,
      anim: p.anim,
      weapon: p.weapon,
      hp: p.hp,
      alive: p.alive,
      vehicleId: p.vehicleId,
      cosmetics: p.cosmetics,
    }));

    const snapshotVehicles = Array.from(room.vehicles.values());

    broadcastRoom(room, {
      type: 'world_tick',
      t: now,
      players: snapshotPlayers,
      vehicles: snapshotVehicles,
    });
  }
}, 50);

// Sincronizar salas con Supabase cada 30s
setInterval(() => {
  void syncRoomsToSupabase();
}, 30_000);

// Reaper: borra salas personalizadas vacías (antes se acumulaban sin límite)
setInterval(() => {
  const now = Date.now();
  for (const room of Array.from(rooms.values())) {
    if (room.isDefault) continue;
    if (
      room.sockets.size === 0 &&
      room.players.size === 0 &&
      now - room.createdAt > EMPTY_ROOM_TTL_MS
    ) {
      deleteRoom(room.id);
    }
  }
}, 30_000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Justice Rivals Render Server] Escuchando en puerto ${PORT}`);
  console.log(`[Supabase] ${supabaseAdmin ? 'Conectado' : 'Modo sin Supabase (solo salas en memoria)'}`);
  void syncRoomsToSupabase();
});
