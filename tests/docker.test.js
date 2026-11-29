const test = require('node:test');
const assert = require('node:assert/strict');

const { sanitizeContainerId, parseDockerPsOutput } = require('../server/sshExec');

test('sanitizeContainerId acepta IDs/nombres válidos y bloquea inyecciones', () => {
  assert.equal(sanitizeContainerId('nginx-proxy_01.prod'), 'nginx-proxy_01.prod');
  assert.equal(sanitizeContainerId('a1b2c3d4e5f6'), 'a1b2c3d4e5f6');

  assert.throws(() => sanitizeContainerId('nginx; rm -rf /'));
  assert.throws(() => sanitizeContainerId('nginx && whoami'));
  assert.throws(() => sanitizeContainerId('$(id)'));
  assert.throws(() => sanitizeContainerId(''));
});

test('parseDockerPsOutput parsea líneas JSON de docker ps correctamente', () => {
  const sample = [
    JSON.stringify({
      ID: '1234567890abcdef123456',
      Names: 'web-app',
      Image: 'nginx:alpine',
      State: 'running',
      Status: 'Up 3 hours',
      Ports: '0.0.0.0:80->80/tcp',
      CreatedAt: '2026-11-28 10:00:00'
    }),
    JSON.stringify({
      ID: 'fedcba0987654321fedcba',
      Names: 'redis-cache',
      Image: 'redis:7',
      State: 'exited',
      Status: 'Exited (0) 2 days ago',
      Ports: '',
      CreatedAt: '2026-11-26 09:00:00'
    })
  ].join('\n');

  const parsed = parseDockerPsOutput(sample);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].name, 'web-app');
  assert.equal(parsed[0].shortId, '1234567890ab');
  assert.equal(parsed[0].state, 'running');
  assert.equal(parsed[1].state, 'exited');
});
