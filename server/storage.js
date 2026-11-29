const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { encrypt, decrypt, isEncrypted } = require('./crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = process.env.WEBSSH_DB_PATH || path.join(DATA_DIR, 'webssh.db');

let db = null;

function getDb() {
  if (db) return db;

  if (DB_PATH !== ':memory:') {
    const dir = path.dirname(DB_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      username TEXT PRIMARY KEY,
      displayName TEXT,
      email TEXT,
      dn TEXT,
      ldapGroups TEXT,
      role TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'pending',
      accessGroups TEXT NOT NULL DEFAULT '[]',
      lastLoginAt TEXT,
      createdAt TEXT,
      updatedAt TEXT
    );

    CREATE TABLE IF NOT EXISTS access_groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      serverIds TEXT NOT NULL DEFAULT '[]',
      serverGroups TEXT NOT NULL DEFAULT '[]',
      serverTags TEXT NOT NULL DEFAULT '[]',
      memberUsernames TEXT NOT NULL DEFAULT '[]',
      createdAt TEXT,
      updatedAt TEXT
    );

    CREATE TABLE IF NOT EXISTS ssh_keys (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      keyType TEXT DEFAULT 'Genérica',
      description TEXT DEFAULT '',
      privateKey TEXT,
      passphrase TEXT,
      createdAt TEXT,
      updatedAt TEXT
    );

    CREATE TABLE IF NOT EXISTS servers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      host TEXT NOT NULL,
      port INTEGER NOT NULL DEFAULT 22,
      username TEXT NOT NULL,
      authType TEXT NOT NULL DEFAULT 'password',
      keyId TEXT,
      password TEXT,
      privateKey TEXT,
      passphrase TEXT,
      tags TEXT NOT NULL DEFAULT '[]',
      groupName TEXT NOT NULL DEFAULT 'General',
      assignedUsernames TEXT NOT NULL DEFAULT '[]',
      jumpServerId TEXT,
      description TEXT DEFAULT '',
      createdAt TEXT,
      updatedAt TEXT
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      timestamp TEXT NOT NULL,
      username TEXT NOT NULL,
      userDisplayName TEXT,
      serverId TEXT,
      serverName TEXT,
      serverHost TEXT,
      clientIp TEXT,
      status TEXT NOT NULL,
      durationSeconds INTEGER,
      details TEXT DEFAULT '',
      recordingFile TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_logs(timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_username ON audit_logs(username);

    CREATE TABLE IF NOT EXISTS known_hosts (
      host TEXT NOT NULL,
      port INTEGER NOT NULL DEFAULT 22,
      fingerprint TEXT NOT NULL,
      algorithm TEXT DEFAULT 'ssh',
      firstSeenAt TEXT,
      updatedAt TEXT,
      PRIMARY KEY (host, port)
    );
  `);

  migrateLegacyJsonFiles(db);
  return db;
}

function safeJsonParse(str, fallback = []) {
  if (!str) return fallback;
  if (typeof str !== 'string') return str;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function migrateLegacyJsonFiles(database) {
  if (DB_PATH === ':memory:') return;

  const readJsonIfExists = (filename) => {
    const filePath = path.join(DATA_DIR, filename);
    if (!fs.existsSync(filePath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      return { filePath, data: parsed };
    } catch {
      return null;
    }
  };

  const backupFile = (filePath) => {
    try {
      fs.renameSync(filePath, `${filePath}.bak`);
    } catch {}
  };

  // 1. Users
  const usersCount = database.prepare('SELECT COUNT(*) as c FROM users').get().c;
  const legacyUsers = readJsonIfExists('users.json');
  if (usersCount === 0 && legacyUsers && Array.isArray(legacyUsers.data)) {
    const stmt = database.prepare(`
      INSERT OR IGNORE INTO users (username, displayName, email, dn, ldapGroups, role, status, accessGroups, lastLoginAt, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const u of legacyUsers.data) {
      stmt.run(
        u.username,
        u.displayName || u.username,
        u.email || '',
        u.dn || '',
        JSON.stringify(u.ldapGroups || []),
        u.role || 'user',
        u.status || 'pending',
        JSON.stringify(u.accessGroups || []),
        u.lastLoginAt || null,
        u.createdAt || new Date().toISOString(),
        u.updatedAt || new Date().toISOString()
      );
    }
    backupFile(legacyUsers.filePath);
  }

  // 2. Access Groups
  const groupsCount = database.prepare('SELECT COUNT(*) as c FROM access_groups').get().c;
  const legacyGroups = readJsonIfExists('groups.json');
  if (groupsCount === 0 && legacyGroups && Array.isArray(legacyGroups.data)) {
    const stmt = database.prepare(`
      INSERT OR IGNORE INTO access_groups (id, name, description, serverIds, serverGroups, serverTags, memberUsernames, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const g of legacyGroups.data) {
      stmt.run(
        g.id,
        g.name || 'Grupo',
        g.description || '',
        JSON.stringify(g.serverIds || []),
        JSON.stringify(g.serverGroups || []),
        JSON.stringify(g.serverTags || []),
        JSON.stringify(g.memberUsernames || []),
        g.createdAt || new Date().toISOString(),
        g.updatedAt || new Date().toISOString()
      );
    }
    backupFile(legacyGroups.filePath);
  }

  // 3. SSH Keys
  const keysCount = database.prepare('SELECT COUNT(*) as c FROM ssh_keys').get().c;
  const legacyKeys = readJsonIfExists('keys.json');
  if (keysCount === 0 && legacyKeys && Array.isArray(legacyKeys.data)) {
    const stmt = database.prepare(`
      INSERT OR IGNORE INTO ssh_keys (id, name, keyType, description, privateKey, passphrase, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const k of legacyKeys.data) {
      const pk = k.privateKey && !isEncrypted(k.privateKey) ? encrypt(k.privateKey) : (k.privateKey || null);
      const pp = k.passphrase && !isEncrypted(k.passphrase) ? encrypt(k.passphrase) : (k.passphrase || null);
      stmt.run(
        k.id,
        k.name || 'Clave SSH',
        k.keyType || 'Genérica',
        k.description || '',
        pk,
        pp,
        k.createdAt || new Date().toISOString(),
        k.updatedAt || new Date().toISOString()
      );
    }
    backupFile(legacyKeys.filePath);
  }

  // 4. Servers
  const serversCount = database.prepare('SELECT COUNT(*) as c FROM servers').get().c;
  const legacyServers = readJsonIfExists('servers.json');
  if (serversCount === 0 && legacyServers && Array.isArray(legacyServers.data)) {
    const stmt = database.prepare(`
      INSERT OR IGNORE INTO servers (id, name, host, port, username, authType, keyId, password, privateKey, passphrase, tags, groupName, assignedUsernames, jumpServerId, description, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const s of legacyServers.data) {
      const pwd = s.password && !isEncrypted(s.password) ? encrypt(s.password) : (s.password || null);
      const pk = s.privateKey && !isEncrypted(s.privateKey) ? encrypt(s.privateKey) : (s.privateKey || null);
      const pp = s.passphrase && !isEncrypted(s.passphrase) ? encrypt(s.passphrase) : (s.passphrase || null);
      const tags = Array.isArray(s.tags) ? s.tags : (s.group ? [s.group] : ['General']);
      const groupName = s.group || tags[0] || 'General';
      stmt.run(
        s.id,
        s.name || s.host,
        s.host,
        Number(s.port) || 22,
        s.username,
        s.authType || 'password',
        s.keyId || null,
        pwd,
        pk,
        pp,
        JSON.stringify(tags),
        groupName,
        JSON.stringify(s.assignedUsernames || []),
        s.jumpServerId || null,
        s.description || '',
        s.createdAt || new Date().toISOString(),
        s.updatedAt || new Date().toISOString()
      );
    }
    backupFile(legacyServers.filePath);
  } else if (serversCount === 0 && !legacyServers) {
    // Seed inicial
    database.prepare(`
      INSERT OR IGNORE INTO servers (id, name, host, port, username, authType, tags, groupName, description, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'srv-local',
      'Localhost (Ejemplo)',
      '127.0.0.1',
      22,
      'root',
      'password',
      JSON.stringify(['Desarrollo', 'Local']),
      'Desarrollo',
      'Servidor local o máquina de pruebas',
      new Date().toISOString(),
      new Date().toISOString()
    );
  }

  // 5. Audit Logs
  const auditCount = database.prepare('SELECT COUNT(*) as c FROM audit_logs').get().c;
  const legacyAudit = readJsonIfExists('audit_logs.json');
  if (auditCount === 0 && legacyAudit && Array.isArray(legacyAudit.data)) {
    const stmt = database.prepare(`
      INSERT OR IGNORE INTO audit_logs (id, timestamp, username, userDisplayName, serverId, serverName, serverHost, clientIp, status, durationSeconds, details, recordingFile)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const l of legacyAudit.data.slice(0, 2000)) {
      stmt.run(
        l.id,
        l.timestamp || new Date().toISOString(),
        l.username || 'desconocido',
        l.userDisplayName || l.username || 'desconocido',
        l.serverId || null,
        l.serverName || 'Desconocido',
        l.serverHost || 'N/A',
        l.clientIp || '127.0.0.1',
        l.status || 'success',
        l.durationSeconds ?? null,
        l.details || '',
        l.recordingFile || null
      );
    }
    backupFile(legacyAudit.filePath);
  }

  // 6. Known Hosts
  const khCount = database.prepare('SELECT COUNT(*) as c FROM known_hosts').get().c;
  const legacyKh = readJsonIfExists('known_hosts.json');
  if (khCount === 0 && legacyKh && Array.isArray(legacyKh.data)) {
    const stmt = database.prepare(`
      INSERT OR IGNORE INTO known_hosts (host, port, fingerprint, algorithm, firstSeenAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const h of legacyKh.data) {
      stmt.run(h.host, Number(h.port) || 22, h.fingerprint, h.algorithm || 'ssh', h.firstSeenAt, h.updatedAt);
    }
    backupFile(legacyKh.filePath);
  }
}

function detectKeyType(privateKey) {
  if (!privateKey) return 'Desconocido';
  if (privateKey.includes('ED25519')) return 'Ed25519';
  if (privateKey.includes('RSA')) return 'RSA';
  if (privateKey.includes('EC')) return 'ECDSA';
  if (privateKey.includes('OPENSSH')) return 'OpenSSH';
  return 'Genérica';
}

// ----------------------------------------------------
// GESTOR DE USUARIOS Y APROBACIÓN LDAP
// ----------------------------------------------------
function mapUserRow(row) {
  if (!row) return null;
  return {
    username: row.username,
    displayName: row.displayName,
    email: row.email,
    dn: row.dn,
    ldapGroups: safeJsonParse(row.ldapGroups, []),
    role: row.role,
    status: row.status,
    accessGroups: safeJsonParse(row.accessGroups, []),
    lastLoginAt: row.lastLoginAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

function getUsers() {
  return getDb().prepare('SELECT * FROM users ORDER BY createdAt ASC').all().map(mapUserRow);
}

function getUser(username) {
  if (!username) return null;
  const row = getDb().prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?)').get(username);
  return mapUserRow(row);
}

function saveUser(userData) {
  const database = getDb();
  const existing = getUser(userData.username);
  const now = new Date().toISOString();

  const record = {
    username: userData.username,
    displayName: userData.displayName || existing?.displayName || userData.username,
    email: userData.email ?? existing?.email ?? '',
    dn: userData.dn ?? existing?.dn ?? '',
    ldapGroups: Array.isArray(userData.ldapGroups) ? userData.ldapGroups : (existing?.ldapGroups || []),
    role: userData.role || existing?.role || 'user',
    status: userData.status || existing?.status || 'pending',
    accessGroups: Array.isArray(userData.accessGroups) ? userData.accessGroups : (existing?.accessGroups || []),
    lastLoginAt: userData.lastLoginAt ?? existing?.lastLoginAt ?? null,
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };

  database.prepare(`
    INSERT INTO users (username, displayName, email, dn, ldapGroups, role, status, accessGroups, lastLoginAt, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(username) DO UPDATE SET
      displayName = excluded.displayName,
      email = excluded.email,
      dn = excluded.dn,
      ldapGroups = excluded.ldapGroups,
      role = excluded.role,
      status = excluded.status,
      accessGroups = excluded.accessGroups,
      lastLoginAt = excluded.lastLoginAt,
      updatedAt = excluded.updatedAt
  `).run(
    record.username,
    record.displayName,
    record.email,
    record.dn,
    JSON.stringify(record.ldapGroups),
    record.role,
    record.status,
    JSON.stringify(record.accessGroups),
    record.lastLoginAt,
    record.createdAt,
    record.updatedAt
  );

  return getUser(record.username);
}

function updateUserStatus(username, updates) {
  const existing = getUser(username);
  if (!existing) {
    throw new Error('Usuario no encontrado');
  }
  return saveUser({
    ...existing,
    ...updates,
    username: existing.username
  });
}

function getPendingUsersCount() {
  return getDb().prepare("SELECT COUNT(*) as c FROM users WHERE status = 'pending'").get().c;
}

// ----------------------------------------------------
// GESTOR DE GRUPOS DE ACCESO (RBAC)
// ----------------------------------------------------
function mapGroupRow(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    serverIds: safeJsonParse(row.serverIds, []),
    serverGroups: safeJsonParse(row.serverGroups, []),
    serverTags: safeJsonParse(row.serverTags, []),
    memberUsernames: safeJsonParse(row.memberUsernames, []),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

function getGroups() {
  return getDb().prepare('SELECT * FROM access_groups ORDER BY createdAt ASC').all().map(mapGroupRow);
}

function saveGroup(groupData) {
  const database = getDb();
  const id = groupData.id || `grp-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`;
  const existing = database.prepare('SELECT createdAt FROM access_groups WHERE id = ?').get(id);
  const now = new Date().toISOString();

  database.prepare(`
    INSERT INTO access_groups (id, name, description, serverIds, serverGroups, serverTags, memberUsernames, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      description = excluded.description,
      serverIds = excluded.serverIds,
      serverGroups = excluded.serverGroups,
      serverTags = excluded.serverTags,
      memberUsernames = excluded.memberUsernames,
      updatedAt = excluded.updatedAt
  `).run(
    id,
    groupData.name || 'Nuevo Grupo',
    groupData.description || '',
    JSON.stringify(Array.isArray(groupData.serverIds) ? groupData.serverIds : []),
    JSON.stringify(Array.isArray(groupData.serverGroups) ? groupData.serverGroups : []),
    JSON.stringify(Array.isArray(groupData.serverTags) ? groupData.serverTags : []),
    JSON.stringify(Array.isArray(groupData.memberUsernames) ? groupData.memberUsernames : []),
    existing?.createdAt || now,
    now
  );

  return getGroups();
}

function deleteGroup(id) {
  getDb().prepare('DELETE FROM access_groups WHERE id = ?').run(id);
  return getGroups();
}

// ----------------------------------------------------
// REGISTRO DE AUDITORÍA (AUDIT LOGS)
// ----------------------------------------------------
function appendAuditLog(entry) {
  const database = getDb();
  const newEntry = {
    id: entry.id || `log-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
    timestamp: entry.timestamp || new Date().toISOString(),
    username: entry.username || 'desconocido',
    userDisplayName: entry.userDisplayName || entry.username || 'desconocido',
    serverId: entry.serverId || null,
    serverName: entry.serverName || 'Desconocido',
    serverHost: entry.serverHost || 'N/A',
    clientIp: entry.clientIp || '127.0.0.1',
    status: entry.status || 'success',
    durationSeconds: entry.durationSeconds ?? null,
    details: entry.details || '',
    recordingFile: entry.recordingFile || null
  };

  database.prepare(`
    INSERT INTO audit_logs (id, timestamp, username, userDisplayName, serverId, serverName, serverHost, clientIp, status, durationSeconds, details, recordingFile)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    newEntry.id,
    newEntry.timestamp,
    newEntry.username,
    newEntry.userDisplayName,
    newEntry.serverId,
    newEntry.serverName,
    newEntry.serverHost,
    newEntry.clientIp,
    newEntry.status,
    newEntry.durationSeconds,
    newEntry.details,
    newEntry.recordingFile
  );

  return newEntry;
}

function updateAuditLogDuration(logId, durationSeconds, recordingFile = null) {
  const database = getDb();
  if (recordingFile) {
    database.prepare('UPDATE audit_logs SET durationSeconds = ?, status = ?, recordingFile = ? WHERE id = ?')
      .run(durationSeconds, 'disconnected', recordingFile, logId);
  } else {
    database.prepare('UPDATE audit_logs SET durationSeconds = ?, status = ? WHERE id = ?')
      .run(durationSeconds, 'disconnected', logId);
  }
}

function getAuditLogs(query = {}) {
  const database = getDb();
  const where = [];
  const params = [];

  if (query.username) {
    where.push('LOWER(username) LIKE ?');
    params.push(`%${query.username.toLowerCase()}%`);
  }
  if (query.serverId) {
    where.push('serverId = ?');
    params.push(query.serverId);
  }
  if (query.status) {
    where.push('status = ?');
    params.push(query.status);
  }

  const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const total = database.prepare(`SELECT COUNT(*) as c FROM audit_logs ${whereClause}`).get(...params).c;

  const limit = Number(query.limit) || 100;
  const offset = Number(query.offset) || 0;
  const logs = database.prepare(`SELECT * FROM audit_logs ${whereClause} ORDER BY timestamp DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset);

  return { total, logs };
}

function getUserAuditLogs(username, limit = 50) {
  if (!username) return [];
  return getDb()
    .prepare('SELECT * FROM audit_logs WHERE LOWER(username) = LOWER(?) ORDER BY timestamp DESC LIMIT ?')
    .all(username, limit);
}

// ----------------------------------------------------
// GESTOR DE LLAVES SSH (KEY VAULT)
// ----------------------------------------------------
function getKeys() {
  const database = getDb();
  const rawKeys = database.prepare('SELECT * FROM ssh_keys ORDER BY createdAt ASC').all();
  const serverKeyCounts = database.prepare('SELECT keyId, COUNT(*) as c FROM servers WHERE keyId IS NOT NULL GROUP BY keyId').all();
  const countMap = new Map(serverKeyCounts.map(r => [r.keyId, r.c]));

  return rawKeys.map(k => ({
    id: k.id,
    name: k.name,
    keyType: k.keyType || 'Genérica',
    description: k.description || '',
    hasPassphrase: Boolean(k.passphrase),
    linkedServersCount: countMap.get(k.id) || 0,
    createdAt: k.createdAt,
    updatedAt: k.updatedAt
  }));
}

function getKeySecret(id) {
  const k = getDb().prepare('SELECT * FROM ssh_keys WHERE id = ?').get(id);
  if (!k) return null;

  return {
    ...k,
    privateKey: k.privateKey ? decrypt(k.privateKey) : null,
    passphrase: k.passphrase ? decrypt(k.passphrase) : null
  };
}

function saveKey(keyData) {
  const database = getDb();
  const id = keyData.id || `key-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`;
  const existing = database.prepare('SELECT * FROM ssh_keys WHERE id = ?').get(id);
  const now = new Date().toISOString();

  let encryptedPrivateKey = existing?.privateKey || null;
  let keyType = existing?.keyType || 'Genérica';
  let encryptedPassphrase = existing?.passphrase || null;

  if (keyData.privateKey) {
    keyType = detectKeyType(keyData.privateKey);
    encryptedPrivateKey = encrypt(keyData.privateKey);
  }

  if (keyData.passphrase) {
    encryptedPassphrase = encrypt(keyData.passphrase);
  } else if (keyData.passphrase === '') {
    encryptedPassphrase = null;
  }

  database.prepare(`
    INSERT INTO ssh_keys (id, name, keyType, description, privateKey, passphrase, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      keyType = excluded.keyType,
      description = excluded.description,
      privateKey = excluded.privateKey,
      passphrase = excluded.passphrase,
      updatedAt = excluded.updatedAt
  `).run(
    id,
    keyData.name || 'Clave SSH',
    keyType,
    keyData.description || '',
    encryptedPrivateKey,
    encryptedPassphrase,
    existing?.createdAt || now,
    now
  );

  return getKeys();
}

function deleteKey(id) {
  getDb().prepare('DELETE FROM ssh_keys WHERE id = ?').run(id);
  return getKeys();
}

// ----------------------------------------------------
// GESTOR DE SERVIDORES Y FILTRADO RBAC
// ----------------------------------------------------
function getServers() {
  const database = getDb();
  const rawServers = database.prepare('SELECT * FROM servers ORDER BY createdAt ASC').all();
  const keysList = getKeys();
  const groupsList = getGroups();

  return rawServers.map(s => {
    const tags = safeJsonParse(s.tags, []);
    const assignedUsernames = safeJsonParse(s.assignedUsernames, []);
    const groupName = s.groupName || tags[0] || 'General';

    let keyInfo = null;
    if (s.keyId) {
      const found = keysList.find(k => k.id === s.keyId);
      if (found) {
        keyInfo = { id: found.id, name: found.name, keyType: found.keyType };
      }
    }

    const belongingGroups = groupsList
      .filter(g =>
        (Array.isArray(g.serverIds) && g.serverIds.includes(s.id)) ||
        (Array.isArray(g.serverGroups) && g.serverGroups.includes(groupName)) ||
        (Array.isArray(g.serverTags) && g.serverTags.some(t => tags.includes(t)))
      )
      .map(g => ({ id: g.id, name: g.name }));

    return {
      id: s.id,
      name: s.name,
      host: s.host,
      port: s.port || 22,
      username: s.username,
      authType: s.authType || 'password',
      keyId: s.keyId || null,
      keyInfo,
      tags,
      group: groupName,
      groups: belongingGroups,
      assignedUsernames,
      jumpServerId: s.jumpServerId || null,
      description: s.description || '',
      hasPassword: Boolean(s.password),
      hasPrivateKey: Boolean(s.privateKey),
      hasPassphrase: Boolean(s.passphrase)
    };
  });
}

function getServersForUser(user) {
  const allServers = getServers();
  if (!user) return [];

  const globalAdminUser = (process.env.GLOBAL_ADMIN_USER || 'admin').trim().toLowerCase();
  const globalAdminCn = (process.env.GLOBAL_ADMIN_CN || '').trim().toLowerCase();
  const username = (user.username || '').trim().toLowerCase();
  const dn = (user.dn || '').trim().toLowerCase();

  const isGlobal = username === globalAdminUser ||
    (globalAdminCn && (dn === globalAdminCn || dn.includes(globalAdminCn))) ||
    user.role === 'global_admin';

  if (isGlobal) {
    return allServers;
  }

  const allGroups = getGroups();
  const userAccessGroups = Array.isArray(user.accessGroups) ? user.accessGroups : [];

  return allServers.filter(server => {
    if (Array.isArray(server.assignedUsernames) && server.assignedUsernames.includes(user.username)) {
      return true;
    }

    for (const grp of allGroups) {
      const isMember = (Array.isArray(grp.memberUsernames) && grp.memberUsernames.includes(user.username)) ||
        userAccessGroups.includes(grp.id);

      if (isMember) {
        if (Array.isArray(grp.serverIds) && grp.serverIds.includes(server.id)) {
          return true;
        }
        if (Array.isArray(grp.serverGroups) && server.group && grp.serverGroups.includes(server.group)) {
          return true;
        }
        if (Array.isArray(grp.serverTags) && Array.isArray(server.tags) && grp.serverTags.some(t => server.tags.includes(t))) {
          return true;
        }
      }
    }

    return false;
  });
}

function getServerSecret(id) {
  const s = getDb().prepare('SELECT * FROM servers WHERE id = ?').get(id);
  if (!s) return null;

  let resolvedAuthType = s.authType || 'password';
  let resolvedPrivateKey = s.privateKey ? decrypt(s.privateKey) : null;
  let resolvedPassphrase = s.passphrase ? decrypt(s.passphrase) : null;
  const resolvedPassword = s.password ? decrypt(s.password) : null;

  if (resolvedAuthType === 'saved_key' && s.keyId) {
    const keySecret = getKeySecret(s.keyId);
    if (keySecret) {
      resolvedPrivateKey = keySecret.privateKey;
      resolvedPassphrase = keySecret.passphrase;
    }
  }

  return {
    id: s.id,
    name: s.name,
    host: s.host,
    port: s.port || 22,
    username: s.username,
    authType: resolvedAuthType,
    keyId: s.keyId || null,
    password: resolvedPassword,
    privateKey: resolvedPrivateKey,
    passphrase: resolvedPassphrase,
    tags: safeJsonParse(s.tags, []),
    group: s.groupName || 'General',
    assignedUsernames: safeJsonParse(s.assignedUsernames, []),
    jumpServerId: s.jumpServerId || null,
    description: s.description || ''
  };
}

function addOrUpdateServer(serverData) {
  const database = getDb();
  const id = serverData.id || `srv-${Date.now()}`;
  const existing = database.prepare('SELECT * FROM servers WHERE id = ?').get(id);
  const now = new Date().toISOString();

  const encryptedPassword = serverData.password
    ? encrypt(serverData.password)
    : (existing?.password || null);

  const encryptedPrivateKey = serverData.privateKey
    ? encrypt(serverData.privateKey)
    : (existing?.privateKey || null);

  const encryptedPassphrase = serverData.passphrase
    ? encrypt(serverData.passphrase)
    : (existing?.passphrase || null);

  const tags = Array.isArray(serverData.tags) ? serverData.tags : [];
  const groupName = (serverData.group || '').trim() || tags[0] || 'General';
  const assignedUsernames = Array.isArray(serverData.assignedUsernames)
    ? serverData.assignedUsernames
    : (existing ? safeJsonParse(existing.assignedUsernames, []) : []);

  database.prepare(`
    INSERT INTO servers (id, name, host, port, username, authType, keyId, password, privateKey, passphrase, tags, groupName, assignedUsernames, jumpServerId, description, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      host = excluded.host,
      port = excluded.port,
      username = excluded.username,
      authType = excluded.authType,
      keyId = excluded.keyId,
      password = excluded.password,
      privateKey = excluded.privateKey,
      passphrase = excluded.passphrase,
      tags = excluded.tags,
      groupName = excluded.groupName,
      assignedUsernames = excluded.assignedUsernames,
      jumpServerId = excluded.jumpServerId,
      description = excluded.description,
      updatedAt = excluded.updatedAt
  `).run(
    id,
    serverData.name || serverData.host,
    serverData.host,
    Number(serverData.port) || 22,
    serverData.username,
    serverData.authType || 'password',
    serverData.authType === 'saved_key' ? (serverData.keyId || null) : null,
    encryptedPassword,
    encryptedPrivateKey,
    encryptedPassphrase,
    JSON.stringify(tags),
    groupName,
    JSON.stringify(assignedUsernames),
    serverData.jumpServerId || null,
    serverData.description || '',
    existing?.createdAt || now,
    now
  );

  return getServers();
}

function duplicateServer(id) {
  const database = getDb();
  const orig = database.prepare('SELECT * FROM servers WHERE id = ?').get(id);
  if (!orig) {
    throw new Error('Servidor no encontrado para duplicar');
  }

  const newId = `srv-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`;
  const now = new Date().toISOString();

  database.prepare(`
    INSERT INTO servers (id, name, host, port, username, authType, keyId, password, privateKey, passphrase, tags, groupName, assignedUsernames, jumpServerId, description, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    newId,
    `[Copia] ${orig.name}`,
    orig.host,
    orig.port,
    orig.username,
    orig.authType,
    orig.keyId,
    orig.password,
    orig.privateKey,
    orig.passphrase,
    orig.tags,
    orig.groupName,
    orig.assignedUsernames,
    orig.jumpServerId,
    orig.description,
    now,
    now
  );

  return getServers();
}

function deleteServer(id) {
  getDb().prepare('DELETE FROM servers WHERE id = ?').run(id);
  return getServers();
}

// ----------------------------------------------------
// GESTOR DE HOST KEYS (TOFU / KNOWN HOSTS)
// ----------------------------------------------------
function getKnownHosts() {
  return getDb().prepare('SELECT * FROM known_hosts ORDER BY updatedAt DESC').all();
}

function getKnownHost(host, port = 22) {
  return getDb().prepare('SELECT * FROM known_hosts WHERE host = ? AND port = ?').get(host, Number(port)) || null;
}

function saveKnownHost(host, port = 22, fingerprint, algorithm = 'ssh') {
  const database = getDb();
  const existing = getKnownHost(host, port);
  const now = new Date().toISOString();

  database.prepare(`
    INSERT INTO known_hosts (host, port, fingerprint, algorithm, firstSeenAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(host, port) DO UPDATE SET
      fingerprint = excluded.fingerprint,
      algorithm = excluded.algorithm,
      updatedAt = excluded.updatedAt
  `).run(host, Number(port), fingerprint, algorithm, existing?.firstSeenAt || now, now);

  return getKnownHost(host, port);
}

function deleteKnownHost(host, port = 22) {
  getDb().prepare('DELETE FROM known_hosts WHERE host = ? AND port = ?').run(host, Number(port));
  return getKnownHosts();
}

module.exports = {
  getServers,
  getServersForUser,
  getServerSecret,
  addOrUpdateServer,
  duplicateServer,
  deleteServer,
  getKeys,
  getKeySecret,
  saveKey,
  deleteKey,
  getUsers,
  getUser,
  saveUser,
  updateUserStatus,
  getPendingUsersCount,
  getGroups,
  saveGroup,
  deleteGroup,
  appendAuditLog,
  updateAuditLogDuration,
  getAuditLogs,
  getUserAuditLogs,
  getKnownHosts,
  getKnownHost,
  saveKnownHost,
  deleteKnownHost
};
