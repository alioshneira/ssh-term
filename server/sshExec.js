const { Client } = require('ssh2');
const crypto = require('crypto');
const storage = require('./storage');

const CONTAINER_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

function sanitizeContainerId(containerId) {
  if (!containerId || typeof containerId !== 'string' || !CONTAINER_ID_REGEX.test(containerId)) {
    throw new Error('Identificador de contenedor inválido');
  }
  return containerId;
}

function buildSshConfig(secretServer, options = {}) {
  const sshConfig = {
    host: secretServer.host,
    port: Number(secretServer.port) || 22,
    username: secretServer.username,
    readyTimeout: options.readyTimeout || 20000,
    keepaliveInterval: 10000,
    keepaliveCountMax: 3,
    hostVerifier: (keyHash) => {
      const fingerprint = typeof keyHash === 'string'
        ? keyHash
        : `SHA256:${crypto.createHash('sha256').update(keyHash).digest('base64')}`;
      const known = storage.getKnownHost(secretServer.host, secretServer.port || 22);
      if (!known) {
        storage.saveKnownHost(secretServer.host, secretServer.port || 22, fingerprint);
        return true;
      }
      return known.fingerprint === fingerprint;
    }
  };

  if (secretServer.authType === 'password') {
    sshConfig.password = secretServer.password;
  } else if (secretServer.authType === 'key' || secretServer.authType === 'saved_key') {
    sshConfig.privateKey = secretServer.privateKey;
    if (secretServer.passphrase) {
      sshConfig.passphrase = secretServer.passphrase;
    }
  }

  return sshConfig;
}

/**
 * Abre una conexión SSH (soportando Jump Host si jumpServerId está configurado).
 */
function openSshConnection(serverId, options = {}) {
  return new Promise((resolve, reject) => {
    const secretServer = storage.getServerSecret(serverId);
    if (!secretServer) {
      return reject(new Error('Servidor no encontrado'));
    }

    const connectTarget = (sock = null, jumpClient = null) => {
      const client = new Client();
      const config = buildSshConfig(secretServer, options);
      if (sock) {
        config.sock = sock;
      }

      client.on('ready', () => resolve({ client, jumpClient, secretServer }));
      client.on('error', (err) => {
        if (jumpClient) {
          try { jumpClient.end(); } catch {}
        }
        reject(err);
      });
      client.connect(config);
    };

    if (secretServer.jumpServerId) {
      const jumpSecret = storage.getServerSecret(secretServer.jumpServerId);
      if (!jumpSecret) {
        return reject(new Error('Servidor bastión (Jump Host) no encontrado'));
      }
      const jumpClient = new Client();
      jumpClient.on('ready', () => {
        jumpClient.forwardOut(
          '127.0.0.1',
          0,
          secretServer.host,
          Number(secretServer.port) || 22,
          (err, stream) => {
            if (err) {
              try { jumpClient.end(); } catch {}
              return reject(new Error(`Error en túnel Jump Host: ${err.message}`));
            }
            connectTarget(stream, jumpClient);
          }
        );
      });
      jumpClient.on('error', (err) => reject(new Error(`Error conectando al Jump Host: ${err.message}`)));
      jumpClient.connect(buildSshConfig(jumpSecret, options));
    } else {
      connectTarget(null, null);
    }
  });
}

async function execRemoteCommand(serverId, command, timeoutMs = 15000) {
  const { client, jumpClient } = await openSshConnection(serverId, { readyTimeout: timeoutMs });

  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { client.end(); } catch {}
        if (jumpClient) try { jumpClient.end(); } catch {}
        reject(new Error('Tiempo de espera agotado ejecutando comando remoto'));
      }
    }, timeoutMs);

    client.exec(command, (err, stream) => {
      if (err) {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          try { client.end(); } catch {}
          if (jumpClient) try { jumpClient.end(); } catch {}
          reject(err);
        }
        return;
      }

      let stdout = '';
      let stderr = '';

      stream.on('data', (chunk) => {
        stdout += chunk.toString('utf-8');
      });

      stream.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf-8');
      });

      stream.on('close', (code) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          try { client.end(); } catch {}
          if (jumpClient) try { jumpClient.end(); } catch {}
          resolve({ stdout, stderr, code: code ?? 0 });
        }
      });
    });
  });
}

function parseDockerPsOutput(stdout) {
  if (!stdout || !stdout.trim()) return [];
  return stdout
    .trim()
    .split('\n')
    .map((line) => {
      try {
        const raw = JSON.parse(line);
        return {
          id: raw.ID || '',
          shortId: (raw.ID || '').slice(0, 12),
          name: raw.Names || '',
          image: raw.Image || '',
          state: (raw.State || '').toLowerCase(),
          status: raw.Status || '',
          ports: raw.Ports || '',
          createdAt: raw.CreatedAt || ''
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

module.exports = {
  sanitizeContainerId,
  buildSshConfig,
  openSshConnection,
  execRemoteCommand,
  parseDockerPsOutput
};
