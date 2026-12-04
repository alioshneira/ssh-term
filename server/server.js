require('dotenv').config();

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const url = require('url');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { WebSocketServer, WebSocket } = require('ws');
const { Client } = require('ssh2');
const jwt = require('jsonwebtoken');

const storage = require('./storage');
const ldap = require('./ldap');
const rbac = require('./rbac');
const sshExec = require('./sshExec');

const PORT = process.env.PORT || 3001;
const JWT_SECRET = process.env.JWT_SECRET || 'ssh-term-secret-key-fallback-2026';
const SSH_IDLE_TIMEOUT_MS = Number(process.env.SSH_IDLE_TIMEOUT_MINUTES ?? 30) * 60 * 1000;

// Lista de tokens JWT revocados en memoria (logout explícito)
const revokedTokens = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [tok, exp] of revokedTokens.entries()) {
    if (exp <= now) revokedTokens.delete(tok);
  }
}, 15 * 60 * 1000).unref();

function isTokenRevoked(token) {
  return revokedTokens.has(token);
}

const app = express();

app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false
}));

const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map(o => o.trim())
  .filter(Boolean);

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Origen no permitido por CORS'));
  },
  credentials: true
}));

app.use(express.json({ limit: '10mb' }));

// Rate limiter para login (protección contra fuerza bruta)
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.LOGIN_MAX_ATTEMPTS || 15),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos de inicio de sesión. Intenta nuevamente en 15 minutos.' }
});

// Middleware de verificación de Token JWT
function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  let token = null;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7);
  } else if (req.query && req.query.token) {
    token = req.query.token;
  }

  if (!token) {
    return res.status(401).json({ error: 'Acceso no autorizado: Token JWT requerido' });
  }

  if (isTokenRevoked(token)) {
    return res.status(401).json({ error: 'Sesión cerrada o token revocado' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    req.token = token;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Token inválido o expirado' });
  }
}

// ----------------------------------------------------
// RUTAS DE AUTENTICACIÓN LDAP Y APROBACIÓN DE USUARIOS
// ----------------------------------------------------
app.post('/api/auth/login', loginLimiter, async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Usuario y contraseña son requeridos' });
  }
  const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1';

  try {
    // 1. Validar credenciales con LDAP
    const userProfile = await ldap.authenticate(username, password);

    // 2. Comprobar si es el Administrador Global configurado en .env
    const isGlobal = rbac.isGlobalAdmin(userProfile);

    let userRecord = storage.getUser(userProfile.username);

    if (isGlobal) {
      // El administrador global se auto-aprueba con rol global_admin permanente
      userRecord = storage.saveUser({
        username: userProfile.username,
        displayName: userProfile.displayName,
        email: userProfile.email,
        dn: userProfile.dn,
        ldapGroups: userProfile.groups,
        role: 'global_admin',
        status: 'active',
        accessGroups: ['*'],
        lastLoginAt: new Date().toISOString()
      });
    } else {
      // Si no existe, registrarlo con estado 'pending' (requiere aprobación)
      if (!userRecord) {
        userRecord = storage.saveUser({
          username: userProfile.username,
          displayName: userProfile.displayName,
          email: userProfile.email,
          dn: userProfile.dn,
          ldapGroups: userProfile.groups,
          role: 'user',
          status: 'pending',
          accessGroups: [],
          lastLoginAt: null
        });

        return res.status(403).json({
          code: 'ACCOUNT_PENDING',
          error: 'Tu cuenta ha sido registrada en el sistema, pero requiere aprobación por el Administrador Global antes de poder ingresar.'
        });
      }

      // Si existe pero está pendiente de aprobación
      if (userRecord.status === 'pending') {
        return res.status(403).json({
          code: 'ACCOUNT_PENDING',
          error: 'Tu cuenta aún está pendiente de aprobación por el Administrador Global. Por favor contacta al administrador.'
        });
      }

      // Si la cuenta ha sido deshabilitada
      if (userRecord.status === 'disabled') {
        return res.status(403).json({
          code: 'ACCOUNT_DISABLED',
          error: 'Tu cuenta ha sido deshabilitada por el Administrador.'
        });
      }

      // Usuario activo: actualizar última fecha de login
      userRecord = storage.saveUser({
        ...userRecord,
        displayName: userProfile.displayName || userRecord.displayName,
        email: userProfile.email || userRecord.email,
        dn: userProfile.dn || userRecord.dn,
        ldapGroups: userProfile.groups || userRecord.ldapGroups,
        lastLoginAt: new Date().toISOString()
      });
    }

    // 3. Emitir token JWT con roles y grupos de acceso
    const token = jwt.sign(
      {
        username: userRecord.username,
        displayName: userRecord.displayName,
        email: userRecord.email,
        dn: userRecord.dn,
        role: userRecord.role,
        accessGroups: userRecord.accessGroups,
        isGlobalAdmin: isGlobal
      },
      JWT_SECRET,
      { expiresIn: '24h' }
    );

    res.json({
      success: true,
      token,
      user: {
        username: userRecord.username,
        displayName: userRecord.displayName,
        email: userRecord.email,
        role: userRecord.role,
        status: userRecord.status,
        accessGroups: userRecord.accessGroups,
        isGlobalAdmin: isGlobal
      },
      pendingUsersCount: isGlobal ? storage.getPendingUsersCount() : 0
    });
  } catch (err) {
    storage.appendAuditLog({
      username: username || 'desconocido',
      userDisplayName: username || 'desconocido',
      serverId: null,
      serverName: 'Portal WebSSH (Login)',
      serverHost: 'Auth LDAP',
      clientIp,
      status: 'failed',
      details: `Intento de login fallido: ${err.message}`
    });
    res.status(401).json({ error: err.message });
  }
});

app.post('/api/auth/logout', authMiddleware, (req, res) => {
  if (req.token && req.user && req.user.exp) {
    revokedTokens.set(req.token, req.user.exp * 1000);
  }
  res.json({ success: true });
});

app.get('/api/auth/me', authMiddleware, (req, res) => {
  const isGlobal = rbac.isGlobalAdmin(req.user);
  res.json({
    user: req.user,
    pendingUsersCount: isGlobal ? storage.getPendingUsersCount() : 0
  });
});

// ----------------------------------------------------
// RUTAS DE ADMINISTRACIÓN (USUARIOS, APROBACIÓN, GRUPOS, LOGS)
// ----------------------------------------------------
app.get('/api/admin/users', authMiddleware, rbac.requireAdmin, (req, res) => {
  res.json(storage.getUsers());
});

app.post('/api/admin/users/:username/status', authMiddleware, rbac.requireAdmin, (req, res) => {
  try {
    const { status, role, accessGroups } = req.body;
    const updatedUser = storage.updateUserStatus(req.params.username, {
      status,
      role,
      accessGroups
    });
    res.json({ success: true, user: updatedUser, users: storage.getUsers() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/admin/groups', authMiddleware, rbac.requireAdmin, (req, res) => {
  res.json(storage.getGroups());
});

app.post('/api/admin/groups', authMiddleware, rbac.requireAdmin, (req, res) => {
  try {
    const updatedGroups = storage.saveGroup(req.body);
    res.json({ success: true, groups: updatedGroups });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/admin/groups/:id', authMiddleware, rbac.requireAdmin, (req, res) => {
  try {
    const updatedGroups = storage.deleteGroup(req.params.id);
    res.json({ success: true, groups: updatedGroups });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/admin/servers', authMiddleware, rbac.requireAdmin, (req, res) => {
  res.json(storage.getServers());
});

app.get('/api/admin/known-hosts', authMiddleware, rbac.requireAdmin, (req, res) => {
  res.json(storage.getKnownHosts());
});

app.delete('/api/admin/known-hosts', authMiddleware, rbac.requireAdmin, (req, res) => {
  const { host, port = 22 } = req.body || req.query;
  if (!host) return res.status(400).json({ error: 'Host requerido' });
  res.json({ success: true, knownHosts: storage.deleteKnownHost(host, port) });
});

app.get('/api/admin/audit-logs', authMiddleware, rbac.requireAdmin, (req, res) => {
  res.json(storage.getAuditLogs(req.query));
});

// Ruta para que el usuario consulte su propio historial de accesos
app.get('/api/audit-logs/my', authMiddleware, (req, res) => {
  res.json(storage.getUserAuditLogs(req.user.username));
});

// ----------------------------------------------------
// RUTAS DE SERVIDORES (FILTRADO POR RBAC)
// ----------------------------------------------------
app.get('/api/servers', authMiddleware, (req, res) => {
  // Solo devuelve los servidores a los que el usuario tiene acceso
  res.json(storage.getServersForUser(req.user));
});

app.post('/api/servers', authMiddleware, rbac.requireAdmin, (req, res) => {
  const server = req.body;
  if (!server.host || !server.username) {
    return res.status(400).json({ error: 'Host y usuario son requeridos' });
  }
  storage.addOrUpdateServer(server);
  res.json({ success: true, servers: storage.getServersForUser(req.user) });
});

app.post('/api/servers/import', authMiddleware, rbac.requireAdmin, (req, res) => {
  const { servers: list, defaultGroup = 'General', defaultAuthType = 'password', defaultKeyId = '' } = req.body || {};
  if (!Array.isArray(list) || list.length === 0) {
    return res.status(400).json({ error: 'Debes proporcionar al menos un servidor válido para importar.' });
  }

  let importedCount = 0;
  const skipped = [];

  for (const item of list) {
    const host = (item.host || '').trim();
    const username = (item.username || '').trim();
    if (!host || !username) {
      skipped.push(item.name || host || 'sin-datos');
      continue;
    }

    const groupName = (item.group || defaultGroup || 'General').trim();
    const rawTags = Array.isArray(item.tags)
      ? item.tags
      : (typeof item.tags === 'string' && item.tags.trim()
        ? item.tags.split(/[;|,]/).map(t => t.trim()).filter(Boolean)
        : [groupName]);

    const authType = item.authType || (item.password ? 'password' : defaultAuthType);

    storage.addOrUpdateServer({
      id: `srv-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
      name: (item.name || host).trim(),
      host,
      port: Number(item.port) || 22,
      username,
      authType,
      keyId: authType === 'saved_key' ? (item.keyId || defaultKeyId || null) : null,
      password: item.password || undefined,
      group: groupName,
      tags: rawTags.length > 0 ? rawTags : [groupName],
      description: (item.description || '').trim()
    });
    importedCount += 1;
  }

  storage.appendAuditLog({
    username: req.user.username,
    userDisplayName: req.user.displayName,
    serverId: null,
    serverName: `Importación masiva (${importedCount} servidores)`,
    serverHost: 'Inventario',
    clientIp: req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1',
    status: 'success',
    details: `Importados ${importedCount} servidores${skipped.length ? ` (omitidos: ${skipped.length})` : ''}`
  });

  res.json({
    success: true,
    importedCount,
    skippedCount: skipped.length,
    servers: storage.getServersForUser(req.user)
  });
});

app.post('/api/servers/:id/duplicate', authMiddleware, rbac.requireAdmin, (req, res) => {
  try {
    storage.duplicateServer(req.params.id);
    res.json({ success: true, servers: storage.getServersForUser(req.user) });
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.delete('/api/servers/:id', authMiddleware, rbac.requireAdmin, (req, res) => {
  storage.deleteServer(req.params.id);
  res.json({ success: true, servers: storage.getServersForUser(req.user) });
});

// ----------------------------------------------------
// RUTAS DE KEY VAULT (LLAVES SSH)
// ----------------------------------------------------
app.get('/api/keys', authMiddleware, rbac.requireAdmin, (req, res) => {
  res.json(storage.getKeys());
});

app.post('/api/keys', authMiddleware, rbac.requireAdmin, (req, res) => {
  const keyData = req.body;
  if (!keyData.name) {
    return res.status(400).json({ error: 'El nombre de la llave es requerido' });
  }
  const updatedList = storage.saveKey(keyData);
  res.json({ success: true, keys: updatedList });
});

app.delete('/api/keys/:id', authMiddleware, rbac.requireAdmin, (req, res) => {
  const updatedList = storage.deleteKey(req.params.id);
  res.json({ success: true, keys: updatedList });
});

// ----------------------------------------------------
// RUTAS DE ADMINISTRACIÓN DE CONTENEDORES DOCKER REMOTOS
// ----------------------------------------------------
app.get('/api/servers/:id/docker/containers', authMiddleware, async (req, res) => {
  const serverId = req.params.id;
  if (!rbac.canAccessServer(req.user, serverId)) {
    return res.status(403).json({ error: 'Acceso denegado a este servidor' });
  }

  try {
    const result = await sshExec.execRemoteCommand(
      serverId,
      `docker ps -a --no-trunc --format '{{json .}}'`,
      15000
    );

    if (result.code !== 0) {
      return res.status(400).json({
        error: result.stderr?.trim() || 'No se pudo ejecutar docker ps en el servidor remoto (verifica que Docker esté instalado y el usuario tenga permisos).'
      });
    }

    const containers = sshExec.parseDockerPsOutput(result.stdout);
    res.json({ containers });
  } catch (err) {
    res.status(500).json({ error: `Error consultando Docker: ${err.message}` });
  }
});

app.get('/api/servers/:id/docker/containers/:containerId/logs', authMiddleware, async (req, res) => {
  const { id: serverId, containerId } = req.params;
  if (!rbac.canAccessServer(req.user, serverId)) {
    return res.status(403).json({ error: 'Acceso denegado a este servidor' });
  }

  try {
    const safeId = sshExec.sanitizeContainerId(containerId);
    const tail = Math.min(Math.max(Number(req.query.tail) || 200, 10), 1000);
    const result = await sshExec.execRemoteCommand(
      serverId,
      `docker logs --tail ${tail} --timestamps ${safeId} 2>&1`,
      15000
    );

    res.json({ logs: result.stdout || result.stderr || '' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/servers/:id/docker/containers/:containerId/action', authMiddleware, rbac.requireAdmin, async (req, res) => {
  const { id: serverId, containerId } = req.params;
  const { action } = req.body;
  const allowedActions = ['start', 'stop', 'restart'];

  if (!allowedActions.includes(action)) {
    return res.status(400).json({ error: 'Acción inválida. Permitidas: start, stop, restart' });
  }
  if (!rbac.canAccessServer(req.user, serverId)) {
    return res.status(403).json({ error: 'Acceso denegado a este servidor' });
  }

  const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1';
  const srv = storage.getServerSecret(serverId);

  try {
    const safeId = sshExec.sanitizeContainerId(containerId);
    const result = await sshExec.execRemoteCommand(serverId, `docker ${action} ${safeId}`, 20000);

    storage.appendAuditLog({
      username: req.user.username,
      userDisplayName: req.user.displayName,
      serverId,
      serverName: srv ? srv.name : serverId,
      serverHost: srv ? srv.host : 'N/A',
      clientIp,
      status: result.code === 0 ? 'success' : 'failed',
      details: `Docker ${action} en contenedor ${safeId}${result.code !== 0 ? `: ${result.stderr}` : ''}`
    });

    if (result.code !== 0) {
      return res.status(400).json({ error: result.stderr?.trim() || `Fallo al ejecutar docker ${action}` });
    }

    res.json({ success: true, message: `Contenedor ${safeId}: ${action} ejecutado` });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ----------------------------------------------------
// RUTAS DE EXPLORADOR SFTP
// ----------------------------------------------------
app.get('/api/servers/:id/sftp/list', authMiddleware, async (req, res) => {
  const serverId = req.params.id;
  if (!rbac.canAccessServer(req.user, serverId)) {
    return res.status(403).json({ error: 'Acceso denegado a este servidor' });
  }

  const remotePath = req.query.path || '.';
  let conn = null;
  let jump = null;
  try {
    const opened = await sshExec.openSshConnection(serverId);
    conn = opened.client;
    jump = opened.jumpClient;

    conn.sftp((err, sftp) => {
      if (err) {
        try { conn.end(); } catch {}
        if (jump) try { jump.end(); } catch {}
        return res.status(500).json({ error: err.message });
      }

      sftp.realpath(remotePath, (rpErr, resolvedPath) => {
        const targetDir = rpErr ? remotePath : resolvedPath;
        sftp.readdir(targetDir, (rdErr, list) => {
          try { conn.end(); } catch {}
          if (jump) try { jump.end(); } catch {}
          if (rdErr) {
            return res.status(400).json({ error: rdErr.message });
          }

          const entries = list.map(item => ({
            name: item.filename,
            size: item.attrs?.size || 0,
            isDir: Boolean(item.attrs && (item.attrs.mode & 0o40000)),
            modifyTime: item.attrs?.mtime ? new Date(item.attrs.mtime * 1000).toISOString() : null
          })).sort((a, b) => {
            if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
            return a.name.localeCompare(b.name);
          });

          res.json({ path: targetDir, entries });
        });
      });
    });
  } catch (err) {
    if (conn) try { conn.end(); } catch {}
    if (jump) try { jump.end(); } catch {}
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/servers/:id/sftp/download', authMiddleware, async (req, res) => {
  const serverId = req.params.id;
  if (!rbac.canAccessServer(req.user, serverId)) {
    return res.status(403).json({ error: 'Acceso denegado a este servidor' });
  }

  const remotePath = req.query.path;
  if (!remotePath) return res.status(400).json({ error: 'Ruta requerida' });

  let conn = null;
  let jump = null;
  try {
    const opened = await sshExec.openSshConnection(serverId);
    conn = opened.client;
    jump = opened.jumpClient;

    conn.sftp((err, sftp) => {
      if (err) {
        try { conn.end(); } catch {}
        if (jump) try { jump.end(); } catch {}
        return res.status(500).json({ error: err.message });
      }

      const fileName = path.posix.basename(remotePath) || 'download';
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(fileName)}"`);
      const readStream = sftp.createReadStream(remotePath);
      readStream.on('error', (sErr) => {
        try { conn.end(); } catch {}
        if (jump) try { jump.end(); } catch {}
        if (!res.headersSent) res.status(400).json({ error: sErr.message });
      });
      readStream.on('close', () => {
        try { conn.end(); } catch {}
        if (jump) try { jump.end(); } catch {}
      });
      readStream.pipe(res);
    });
  } catch (err) {
    if (conn) try { conn.end(); } catch {}
    if (jump) try { jump.end(); } catch {}
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/servers/:id/sftp/upload', authMiddleware, rbac.requireAdmin, async (req, res) => {
  const serverId = req.params.id;
  if (!rbac.canAccessServer(req.user, serverId)) {
    return res.status(403).json({ error: 'Acceso denegado a este servidor' });
  }

  const { remotePath, contentBase64 } = req.body;
  if (!remotePath || !contentBase64) {
    return res.status(400).json({ error: 'remotePath y contentBase64 requeridos' });
  }

  let conn = null;
  let jump = null;
  try {
    const opened = await sshExec.openSshConnection(serverId);
    conn = opened.client;
    jump = opened.jumpClient;
    const buffer = Buffer.from(contentBase64, 'base64');

    conn.sftp((err, sftp) => {
      if (err) {
        try { conn.end(); } catch {}
        if (jump) try { jump.end(); } catch {}
        return res.status(500).json({ error: err.message });
      }

      sftp.writeFile(remotePath, buffer, (wErr) => {
        try { conn.end(); } catch {}
        if (jump) try { jump.end(); } catch {}
        if (wErr) return res.status(400).json({ error: wErr.message });

        storage.appendAuditLog({
          username: req.user.username,
          userDisplayName: req.user.displayName,
          serverId,
          serverName: opened.secretServer.name,
          serverHost: opened.secretServer.host,
          clientIp: req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1',
          status: 'success',
          details: `SFTP subida: ${remotePath} (${buffer.length} bytes)`
        });
        res.json({ success: true });
      });
    });
  } catch (err) {
    if (conn) try { conn.end(); } catch {}
    if (jump) try { jump.end(); } catch {}
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/servers/:id/sftp/rm', authMiddleware, rbac.requireAdmin, async (req, res) => {
  const serverId = req.params.id;
  if (!rbac.canAccessServer(req.user, serverId)) {
    return res.status(403).json({ error: 'Acceso denegado a este servidor' });
  }

  const remotePath = req.query.path || req.body?.path;
  if (!remotePath) return res.status(400).json({ error: 'Ruta requerida' });

  let conn = null;
  let jump = null;
  try {
    const opened = await sshExec.openSshConnection(serverId);
    conn = opened.client;
    jump = opened.jumpClient;

    conn.sftp((err, sftp) => {
      if (err) {
        try { conn.end(); } catch {}
        if (jump) try { jump.end(); } catch {}
        return res.status(500).json({ error: err.message });
      }

      sftp.unlink(remotePath, (uErr) => {
        try { conn.end(); } catch {}
        if (jump) try { jump.end(); } catch {}
        if (uErr) return res.status(400).json({ error: uErr.message });
        res.json({ success: true });
      });
    });
  } catch (err) {
    if (conn) try { conn.end(); } catch {}
    if (jump) try { jump.end(); } catch {}
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/servers/:id/sftp/mkdir', authMiddleware, rbac.requireAdmin, async (req, res) => {
  const serverId = req.params.id;
  if (!rbac.canAccessServer(req.user, serverId)) {
    return res.status(403).json({ error: 'Acceso denegado a este servidor' });
  }

  const { remotePath } = req.body;
  if (!remotePath) return res.status(400).json({ error: 'Ruta del directorio requerida' });

  let conn = null;
  let jump = null;
  try {
    const opened = await sshExec.openSshConnection(serverId);
    conn = opened.client;
    jump = opened.jumpClient;

    conn.sftp((err, sftp) => {
      if (err) {
        try { conn.end(); } catch {}
        if (jump) try { jump.end(); } catch {}
        return res.status(500).json({ error: err.message });
      }

      sftp.mkdir(remotePath, (mErr) => {
        try { conn.end(); } catch {}
        if (jump) try { jump.end(); } catch {}
        if (mErr) return res.status(400).json({ error: mErr.message });

        storage.appendAuditLog({
          username: req.user.username,
          userDisplayName: req.user.displayName,
          serverId,
          serverName: opened.secretServer.name,
          serverHost: opened.secretServer.host,
          clientIp: req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1',
          status: 'success',
          details: `SFTP crear directorio: ${remotePath}`
        });
        res.json({ success: true });
      });
    });
  } catch (err) {
    if (conn) try { conn.end(); } catch {}
    if (jump) try { jump.end(); } catch {}
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// DESCARGA DE GRABACIÓN DE SESIÓN (.cast)
// ----------------------------------------------------
app.get('/api/admin/audit-logs/:id/recording', authMiddleware, rbac.requireAdmin, (req, res) => {
  const { logs } = storage.getAuditLogs({ limit: 2000 });
  const entry = logs.find(l => l.id === req.params.id);
  if (!entry || !entry.recordingFile) {
    return res.status(404).json({ error: 'Grabación no encontrada para esta sesión' });
  }

  const filePath = path.join(__dirname, '..', 'data', 'recordings', path.basename(entry.recordingFile));
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Archivo de grabación no disponible en disco' });
  }

  res.type('application/x-asciicast').send(fs.readFileSync(filePath, 'utf-8'));
});

// ----------------------------------------------------
// HEALTH CHECK TCP POR SERVIDOR
// ----------------------------------------------------
app.get('/api/servers/:id/ping', authMiddleware, (req, res) => {
  const serverId = req.params.id;
  if (!rbac.canAccessServer(req.user, serverId)) {
    return res.status(403).json({ error: 'Acceso denegado' });
  }
  const srv = storage.getServerSecret(serverId);
  if (!srv) return res.status(404).json({ error: 'Servidor no encontrado' });

  const net = require('net');
  const start = Date.now();
  const socket = new net.Socket();
  socket.setTimeout(3000);

  socket.on('connect', () => {
    const latencyMs = Date.now() - start;
    socket.destroy();
    res.json({ online: true, latencyMs });
  });
  socket.on('timeout', () => {
    socket.destroy();
    res.json({ online: false, error: 'Timeout' });
  });
  socket.on('error', (err) => {
    socket.destroy();
    res.json({ online: false, error: err.message });
  });
  socket.connect(Number(srv.port) || 22, srv.host);
});

// ----------------------------------------------------
// TEST DE CONEXIÓN TCP
// ----------------------------------------------------
app.post('/api/test-connection', authMiddleware, (req, res) => {
  const { host, port = 22 } = req.body;
  const net = require('net');
  const socket = new net.Socket();
  socket.setTimeout(4000);

  socket.on('connect', () => {
    socket.destroy();
    res.json({ reachable: true, message: `Puerto ${port} abierto en ${host}` });
  });

  socket.on('timeout', () => {
    socket.destroy();
    res.status(408).json({ reachable: false, message: 'Tiempo de espera agotado al conectar al host' });
  });

  socket.on('error', (err) => {
    socket.destroy();
    res.status(500).json({ reachable: false, message: err.message });
  });

  socket.connect(Number(port), host);
});

// Servir frontend compilado en producción
const distPath = path.join(__dirname, '..', 'dist');
app.use(express.static(distPath));

// Fallback SPA para rutas no coincidentes
app.use((req, res, next) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
    return next();
  }
  res.sendFile(path.join(distPath, 'index.html'), (err) => {
    if (err) {
      res.status(404).send('Frontend no compilado. Ejecuta `npm run build` o inicia en modo desarrollo.');
    }
  });
});

// ----------------------------------------------------
// CONFIGURACIÓN HTTP / HTTPS Y WEBSOCKETS
// ----------------------------------------------------
const SSL_ENABLED = process.env.SSL_ENABLED === 'true';
const SSL_CERT_PATH = process.env.SSL_CERT_PATH
  ? path.resolve(process.env.SSL_CERT_PATH)
  : path.join(__dirname, '..', 'data', 'ssl', 'cert.pem');
const SSL_KEY_PATH = process.env.SSL_KEY_PATH
  ? path.resolve(process.env.SSL_KEY_PATH)
  : path.join(__dirname, '..', 'data', 'ssl', 'key.pem');

let server;
let protocol = 'http';

if (SSL_ENABLED) {
  if (!fs.existsSync(SSL_CERT_PATH) || !fs.existsSync(SSL_KEY_PATH)) {
    console.error(`\n[SSL Error] No se encontraron los certificados en:`);
    console.error(` - Certificado: ${SSL_CERT_PATH}`);
    console.error(` - Clave privada: ${SSL_KEY_PATH}`);
    console.error(`Ejecuta 'npm run ssl:gen' para generar certificados de prueba o desactiva SSL_ENABLED en .env\n`);
    process.exit(1);
  }

  const sslOptions = {
    cert: fs.readFileSync(SSL_CERT_PATH),
    key: fs.readFileSync(SSL_KEY_PATH)
  };

  server = https.createServer(sslOptions, app);
  protocol = 'https';
} else {
  server = http.createServer(app);
}

const wss = new WebSocketServer({ server, path: '/ws/ssh' });

wss.on('connection', (ws, req) => {
  let sshClient = null;
  let jumpClient = null;
  let sshStream = null;
  let isConnected = false;
  let authenticatedUser = null;
  let currentAuditLogId = null;
  let sessionStartTime = null;
  let idleTimer = null;
  let recordingStream = null;
  let recordingFileName = null;

  const finalizeSessionLog = () => {
    if (recordingStream) {
      try { recordingStream.end(); } catch {}
      recordingStream = null;
    }
    if (sessionStartTime && currentAuditLogId) {
      const duration = Math.round((Date.now() - sessionStartTime) / 1000);
      storage.updateAuditLogDuration(currentAuditLogId, duration, recordingFileName);
    }
  };

  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (SSH_IDLE_TIMEOUT_MS > 0 && isConnected) {
      idleTimer = setTimeout(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({
            type: 'status',
            status: 'closed',
            message: `\r\n[Sesión cerrada automáticamente por inactividad (${Math.round(SSH_IDLE_TIMEOUT_MS / 60000)} min)]\r\n`
          }));
        }
        if (sshStream) try { sshStream.end(); } catch (e) {}
        if (sshClient) try { sshClient.end(); } catch (e) {}
      }, SSH_IDLE_TIMEOUT_MS);
    }
  };

  const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1';

  // Validar token JWT en query string si viene provisto
  const parsedUrl = url.parse(req.url, true);
  const tokenFromQuery = parsedUrl.query.token;

  if (tokenFromQuery && !isTokenRevoked(tokenFromQuery)) {
    try {
      authenticatedUser = jwt.verify(tokenFromQuery, JWT_SECRET);
    } catch (e) {}
  }

  ws.on('message', (message) => {
    try {
      const msg = JSON.parse(message);

      if (msg.type === 'init') {
        if (!authenticatedUser) {
          const token = msg.token || tokenFromQuery;
          if (!token || isTokenRevoked(token)) {
            ws.send(JSON.stringify({
              type: 'error',
              message: 'Conexión rechazada: Token de sesión inválido o revocado.'
            }));
            ws.close();
            return;
          }
          try {
            authenticatedUser = jwt.verify(token, JWT_SECRET);
          } catch (jwtErr) {
            ws.send(JSON.stringify({
              type: 'error',
              message: 'Sesión expirada o token inválido. Por favor inicia sesión nuevamente.'
            }));
            ws.close();
            return;
          }
        }

        // Resolución de credenciales: serverId o ad-hoc
        let host = msg.host;
        let port = msg.port || 22;
        let username = msg.username;
        let authType = msg.authType || 'password';
        let password = msg.password;
        let privateKey = msg.privateKey;
        let passphrase = msg.passphrase;
        let keyId = msg.keyId;
        let jumpServerId = msg.jumpServerId || null;
        let serverName = msg.name || `${username}@${host}`;

        const userIsAdmin = rbac.isGlobalAdmin(authenticatedUser) ||
          authenticatedUser.role === 'global_admin' ||
          authenticatedUser.role === 'admin';

        // 1. Control de Acceso RBAC
        if (msg.serverId) {
          const hasAccess = rbac.canAccessServer(authenticatedUser, msg.serverId);
          if (!hasAccess) {
            storage.appendAuditLog({
              username: authenticatedUser.username,
              userDisplayName: authenticatedUser.displayName,
              serverId: msg.serverId,
              serverName: serverName,
              serverHost: host,
              clientIp,
              status: 'rejected_by_rbac',
              details: 'Intento de conexión bloqueado por política de acceso RBAC'
            });

            ws.send(JSON.stringify({
              type: 'error',
              message: 'Acceso denegado: No tienes permisos asignados por el administrador para conectarte a este servidor.'
            }));
            ws.close();
            return;
          }

          const secretServer = storage.getServerSecret(msg.serverId);
          if (secretServer) {
            host = secretServer.host;
            port = secretServer.port || 22;
            username = secretServer.username;
            authType = secretServer.authType;
            password = secretServer.password;
            privateKey = secretServer.privateKey;
            passphrase = secretServer.passphrase;
            jumpServerId = secretServer.jumpServerId || null;
            serverName = secretServer.name;
          }
        } else {
          // Conexión rápida ad-hoc solo permitida a administradores para no eludir RBAC
          if (!userIsAdmin) {
            storage.appendAuditLog({
              username: authenticatedUser.username,
              userDisplayName: authenticatedUser.displayName,
              serverId: null,
              serverName: serverName,
              serverHost: host || 'N/A',
              clientIp,
              status: 'rejected_by_rbac',
              details: 'Conexión ad-hoc denegada a usuario estándar'
            });
            ws.send(JSON.stringify({
              type: 'error',
              message: 'Acceso denegado: Solo los administradores pueden usar Conexión Rápida ad-hoc.'
            }));
            ws.close();
            return;
          }
          if (authType === 'saved_key' && keyId) {
            const secretKey = storage.getKeySecret(keyId);
            if (secretKey) {
              privateKey = secretKey.privateKey;
              passphrase = secretKey.passphrase;
              authType = 'key';
            }
          }
        }

        const cols = msg.cols || 80;
        const rows = msg.rows || 24;
        const term = msg.term || 'xterm-256color';

        if (!host || !username) {
          ws.send(JSON.stringify({
            type: 'error',
            message: 'Faltan parámetros requeridos: host y usuario.'
          }));
          return;
        }

        ws.send(JSON.stringify({
          type: 'status',
          status: 'connecting',
          message: `Iniciando conexión SSH hacia ${username}@${host}:${port}...`
        }));

        sshClient = new Client();

        const sshConfig = {
          host,
          port: Number(port),
          username,
          readyTimeout: 25000,
          keepaliveInterval: 10000,
          keepaliveCountMax: 3,
          hostVerifier: (keyHash) => {
            const fingerprint = typeof keyHash === 'string'
              ? keyHash
              : `SHA256:${crypto.createHash('sha256').update(keyHash).digest('base64')}`;

            const known = storage.getKnownHost(host, port);
            if (!known) {
              // TOFU: Trust On First Use
              storage.saveKnownHost(host, port, fingerprint);
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({
                  type: 'host_key_info',
                  status: 'trusted_new',
                  host,
                  port,
                  fingerprint
                }));
              }
              return true;
            }

            if (known.fingerprint === fingerprint) {
              return true;
            }

            if (msg.trustChangedHostKey === true && userIsAdmin) {
              storage.saveKnownHost(host, port, fingerprint);
              return true;
            }

            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({
                type: 'host_key_mismatch',
                host,
                port,
                expectedFingerprint: known.fingerprint,
                receivedFingerprint: fingerprint,
                canOverride: userIsAdmin
              }));
            }
            return false;
          }
        };

        if (authType === 'password') {
          sshConfig.password = password;
        } else if (authType === 'key' || authType === 'saved_key') {
          sshConfig.privateKey = privateKey;
          if (passphrase) {
            sshConfig.passphrase = passphrase;
          }
        }

        sshClient.on('ready', () => {
          isConnected = true;
          sessionStartTime = Date.now();
          resetIdleTimer();

          let dockerSafeId = null;
          if (msg.dockerContainer && (msg.dockerContainer.id || msg.dockerContainer.name)) {
            try {
              dockerSafeId = sshExec.sanitizeContainerId(msg.dockerContainer.id || msg.dockerContainer.name);
            } catch (sanErr) {
              ws.send(JSON.stringify({ type: 'error', message: sanErr.message }));
              sshClient.end();
              return;
            }
          }

          const containerLabel = msg.dockerContainer?.name || dockerSafeId;

          // Registrar en log de auditoría
          const logEntry = storage.appendAuditLog({
            username: authenticatedUser.username,
            userDisplayName: authenticatedUser.displayName,
            serverId: msg.serverId || null,
            serverName: dockerSafeId ? `${serverName} [🐳 ${containerLabel}]` : serverName,
            serverHost: host,
            clientIp,
            status: 'success',
            details: dockerSafeId
              ? `Shell interactivo en contenedor Docker: ${containerLabel}`
              : 'Conexión SSH establecida con éxito'
          });
          currentAuditLogId = logEntry.id;

          // Iniciar grabación asciinema v2 (.cast)
          if (process.env.SESSION_RECORDING !== 'false') {
            try {
              const recDir = path.join(__dirname, '..', 'data', 'recordings');
              if (!fs.existsSync(recDir)) fs.mkdirSync(recDir, { recursive: true });
              recordingFileName = `${currentAuditLogId}.cast`;
              recordingStream = fs.createWriteStream(path.join(recDir, recordingFileName), { encoding: 'utf-8' });
              const header = {
                version: 2,
                width: Number(cols),
                height: Number(rows),
                timestamp: Math.floor(sessionStartTime / 1000),
                title: serverName
              };
              recordingStream.write(JSON.stringify(header) + '\n');
            } catch (recErr) {
              console.error('[Recording Error]:', recErr.message);
            }
          }

          ws.send(JSON.stringify({
            type: 'status',
            status: 'connected',
            message: dockerSafeId
              ? `¡Conectado al contenedor Docker '${containerLabel}'!`
              : '¡Conexión SSH autenticada con éxito!'
          }));

          const onStreamOpened = (err, stream) => {
            if (err) {
              ws.send(JSON.stringify({
                type: 'error',
                message: `Error al abrir shell interactivo: ${err.message}`
              }));
              sshClient.end();
              return;
            }

            sshStream = stream;

            stream.on('data', (data) => {
              resetIdleTimer();
              const text = data.toString('utf-8');
              if (recordingStream && sessionStartTime) {
                const elapsed = Number(((Date.now() - sessionStartTime) / 1000).toFixed(4));
                recordingStream.write(JSON.stringify([elapsed, 'o', text]) + '\n');
              }
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({
                  type: 'data',
                  data: text
                }));
              }
            });

            stream.on('close', () => {
              if (idleTimer) clearTimeout(idleTimer);
              finalizeSessionLog();

              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({
                  type: 'status',
                  status: 'closed',
                  message: '\r\n[Sesión SSH cerrada por el servidor remoto]\r\n'
                }));
              }
              sshClient.end();
            });

            stream.stderr.on('data', (data) => {
              resetIdleTimer();
              const text = data.toString('utf-8');
              if (recordingStream && sessionStartTime) {
                const elapsed = Number(((Date.now() - sessionStartTime) / 1000).toFixed(4));
                recordingStream.write(JSON.stringify([elapsed, 'o', text]) + '\n');
              }
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({
                  type: 'data',
                  data: text
                }));
              }
            });
          };

          if (dockerSafeId) {
            const dockerCmd = `docker exec -it ${dockerSafeId} /bin/sh -c "command -v bash >/dev/null 2>&1 && exec bash || exec sh"`;
            sshClient.exec(dockerCmd, {
              pty: { term, cols: Number(cols), rows: Number(rows) }
            }, onStreamOpened);
          } else {
            sshClient.shell({
              term,
              cols: Number(cols),
              rows: Number(rows)
            }, onStreamOpened);
          }
        });

        sshClient.on('error', (err) => {
          if (idleTimer) clearTimeout(idleTimer);
          console.error(`[SSH Error ${host}]:`, err.message);

          storage.appendAuditLog({
            username: authenticatedUser ? authenticatedUser.username : 'anónimo',
            userDisplayName: authenticatedUser ? authenticatedUser.displayName : 'anónimo',
            serverId: msg.serverId || null,
            serverName: serverName,
            serverHost: host,
            clientIp,
            status: 'failed',
            details: `Fallo SSH: ${err.message}`
          });

          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
              type: 'error',
              message: `Error de conexión SSH: ${err.message}`
            }));
          }
        });

        sshClient.on('close', () => {
          isConnected = false;
          if (idleTimer) clearTimeout(idleTimer);
          finalizeSessionLog();
          if (jumpClient) {
            try { jumpClient.end(); } catch {}
          }

          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
              type: 'status',
              status: 'disconnected',
              message: '\r\n[Desconectado de SSH]\r\n'
            }));
          }
        });

        try {
          if (jumpServerId) {
            const jumpSecret = storage.getServerSecret(jumpServerId);
            if (!jumpSecret) {
              ws.send(JSON.stringify({ type: 'error', message: 'Servidor bastión (Jump Host) no encontrado.' }));
              return;
            }
            jumpClient = new Client();
            jumpClient.on('ready', () => {
              jumpClient.forwardOut('127.0.0.1', 0, host, Number(port), (fwErr, stream) => {
                if (fwErr) {
                  ws.send(JSON.stringify({ type: 'error', message: `Error en túnel Jump Host: ${fwErr.message}` }));
                  try { jumpClient.end(); } catch {}
                  return;
                }
                sshConfig.sock = stream;
                sshClient.connect(sshConfig);
              });
            });
            jumpClient.on('error', (jErr) => {
              ws.send(JSON.stringify({ type: 'error', message: `Error conectando al Jump Host: ${jErr.message}` }));
            });
            jumpClient.connect(sshExec.buildSshConfig(jumpSecret));
          } else {
            sshClient.connect(sshConfig);
          }
        } catch (connErr) {
          ws.send(JSON.stringify({
            type: 'error',
            message: `Fallo al inicializar cliente SSH: ${connErr.message}`
          }));
        }
      } else if (msg.type === 'data') {
        resetIdleTimer();
        if (sshStream && sshStream.writable) {
          sshStream.write(msg.data);
        }
      } else if (msg.type === 'resize') {
        if (sshStream && msg.cols && msg.rows) {
          sshStream.setWindow(Number(msg.rows), Number(msg.cols), 0, 0);
        }
      } else if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong' }));
      }
    } catch (parseErr) {
      console.error('Error parseando mensaje WebSocket:', parseErr);
    }
  });

  ws.on('close', () => {
    if (idleTimer) clearTimeout(idleTimer);
    finalizeSessionLog();
    if (sshStream) {
      try { sshStream.end(); } catch (e) {}
    }
    if (sshClient) {
      try { sshClient.end(); } catch (e) {}
    }
    if (jumpClient) {
      try { jumpClient.end(); } catch (e) {}
    }
  });

  ws.on('error', (err) => {
    console.error('WebSocket Error:', err);
    if (sshClient) {
      try { sshClient.end(); } catch (e) {}
    }
  });
});

server.listen(PORT, () => {
  console.log(`=========================================`);
  console.log(` WebSSH Terminal Server v2.1 (RBAC & Audit)`);
  console.log(` Protocolo: ${protocol.toUpperCase()} & ${protocol === 'https' ? 'WSS (Cifrado TLS)' : 'WS'}`);
  console.log(` Administrador Global: ${process.env.GLOBAL_ADMIN_USER || 'admin'}`);
  console.log(` Autenticación: LDAP / Active Directory con Aprobación`);
  console.log(` Control de Acceso: RBAC + Grupos de Servidores`);
  console.log(` Acceso en: ${protocol}://localhost:${PORT}`);
  console.log(`=========================================`);
});
