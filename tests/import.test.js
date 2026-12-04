const test = require('node:test');
const assert = require('node:assert/strict');

test('parseServerImportText parsea JSON, CSV y SSH Config correctamente', async () => {
  const { parseServerImportText } = await import('../src/utils/serverImportParser.mjs');

  // 1. JSON
  const jsonRes = parseServerImportText(JSON.stringify([
    { name: 'API', host: '10.0.0.5', port: 2222, username: 'ubuntu', group: 'Prod' }
  ]));
  assert.equal(jsonRes.formatDetected, 'json');
  assert.equal(jsonRes.servers.length, 1);
  assert.equal(jsonRes.servers[0].port, 2222);

  // 2. CSV
  const csvRes = parseServerImportText(
    'name,host,port,username,group\nWeb01,192.168.1.10,22,deploy,Web\nDB01,192.168.1.20,5432,pg,DB'
  );
  assert.equal(csvRes.formatDetected, 'csv');
  assert.equal(csvRes.servers.length, 2);
  assert.equal(csvRes.servers[1].username, 'pg');

  // 3. SSH Config
  const sshCfg = `
Host *
  ServerAliveInterval 60

Host bastion
  HostName 54.10.20.30
  User ec2-user
  Port 2200
`;
  const sshRes = parseServerImportText(sshCfg);
  assert.equal(sshRes.formatDetected, 'ssh_config');
  assert.equal(sshRes.servers.length, 1);
  assert.equal(sshRes.servers[0].name, 'bastion');
  assert.equal(sshRes.servers[0].host, '54.10.20.30');
  assert.equal(sshRes.servers[0].port, 2200);
});
