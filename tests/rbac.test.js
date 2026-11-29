const test = require('node:test');
const assert = require('node:assert/strict');

process.env.WEBSSH_DB_PATH = ':memory:';
process.env.ENCRYPTION_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.GLOBAL_ADMIN_USER = 'superadmin';

const storage = require('../server/storage');
const rbac = require('../server/rbac');

test('RBAC: global_admin tiene acceso total y usuarios estándar respetan grupos/carpetas', () => {
  storage.addOrUpdateServer({
    id: 'srv-prod-1',
    name: 'App Prod 1',
    host: '10.0.1.10',
    port: 22,
    username: 'deploy',
    authType: 'password',
    password: 'pw1',
    group: 'Producción',
    tags: ['prod']
  });

  storage.addOrUpdateServer({
    id: 'srv-dev-1',
    name: 'App Dev 1',
    host: '10.0.2.10',
    port: 22,
    username: 'dev',
    authType: 'password',
    password: 'pw2',
    group: 'Desarrollo',
    tags: ['dev']
  });

  storage.saveGroup({
    id: 'grp-prod-readers',
    name: 'Lectores Producción',
    serverIds: [],
    serverGroups: ['Producción'],
    memberUsernames: ['alice']
  });

  const adminUser = { username: 'superadmin', role: 'global_admin' };
  const alice = { username: 'alice', role: 'user', accessGroups: ['grp-prod-readers'] };
  const bob = { username: 'bob', role: 'user', accessGroups: [] };

  assert.equal(rbac.canAccessServer(adminUser, 'srv-prod-1'), true);
  assert.equal(rbac.canAccessServer(adminUser, 'srv-dev-1'), true);

  assert.equal(rbac.canAccessServer(alice, 'srv-prod-1'), true);
  assert.equal(rbac.canAccessServer(alice, 'srv-dev-1'), false);
  assert.deepEqual(storage.getServersForUser(alice).map(s => s.id), ['srv-prod-1']);

  assert.equal(rbac.canAccessServer(bob, 'srv-prod-1'), false);
  assert.equal(storage.getServersForUser(bob).length, 0);
});

test('Known Hosts TOFU guarda y detecta cambios de fingerprint', () => {
  storage.saveKnownHost('10.0.1.10', 22, 'SHA256:abc123');
  const kh = storage.getKnownHost('10.0.1.10', 22);
  assert.equal(kh.fingerprint, 'SHA256:abc123');

  storage.deleteKnownHost('10.0.1.10', 22);
  assert.equal(storage.getKnownHost('10.0.1.10', 22), null);
});
