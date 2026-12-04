/**
 * Parsea contenido de inventario de servidores en formato JSON, CSV o SSH Config (~/.ssh/config).
 */
export function parseSshConfig(text) {
  const lines = text.split(/\r?\n/);
  const servers = [];
  let current = null;

  const pushCurrent = () => {
    if (!current) return;
    const alias = current.alias;
    const host = current.hostName || alias;
    if (alias && !alias.includes('*') && !alias.includes('?') && host) {
      servers.push({
        name: alias,
        host,
        port: Number(current.port) || 22,
        username: current.user || 'root',
        group: 'Importados',
        tags: ['Importados'],
        description: current.identityFile ? `IdentityFile: ${current.identityFile}` : ''
      });
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;

    const match = line.match(/^(\S+)\s+(.+)$/);
    if (!match) continue;

    const key = match[1].toLowerCase();
    const val = match[2].trim().replace(/^["']|["']$/g, '');

    if (key === 'host') {
      pushCurrent();
      const firstAlias = val.split(/\s+/)[0];
      current = { alias: firstAlias };
    } else if (current) {
      if (key === 'hostname') current.hostName = val;
      else if (key === 'user') current.user = val;
      else if (key === 'port') current.port = val;
      else if (key === 'identityfile') current.identityFile = val;
    }
  }

  pushCurrent();
  return servers;
}

function splitCsvLine(line, delimiter) {
  const result = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export function parseCsvServers(text) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) return [];

  const delimiter = lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',';
  const headers = splitCsvLine(lines[0], delimiter).map(h => h.toLowerCase().trim());

  const servers = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = splitCsvLine(lines[i], delimiter);
    const row = {};
    headers.forEach((h, idx) => {
      row[h] = cols[idx] ?? '';
    });

    const host = row.host || row.hostname || row.ip || '';
    const username = row.username || row.user || row.usuario || 'root';
    if (!host) continue;

    servers.push({
      name: row.name || row.nombre || host,
      host,
      port: Number(row.port || row.puerto) || 22,
      username,
      password: row.password || row.contrasena || '',
      group: row.group || row.grupo || '',
      tags: row.tags || '',
      description: row.description || row.descripcion || ''
    });
  }

  return servers;
}

export function parseServerImportText(text, format = 'auto') {
  const trimmed = (text || '').trim();
  if (!trimmed) return { formatDetected: 'unknown', servers: [] };

  let detected = format;
  if (detected === 'auto') {
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      detected = 'json';
    } else if (/^\s*Host\s+\S+/im.test(trimmed) && !trimmed.split('\n')[0].includes(',')) {
      detected = 'ssh_config';
    } else {
      detected = 'csv';
    }
  }

  if (detected === 'json') {
    const parsed = JSON.parse(trimmed);
    const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.servers) ? parsed.servers : []);
    const servers = arr
      .filter(item => item && (item.host || item.hostname))
      .map(item => ({
        name: item.name || item.host || item.hostname,
        host: item.host || item.hostname,
        port: Number(item.port) || 22,
        username: item.username || item.user || 'root',
        password: item.password || '',
        group: item.group || '',
        tags: item.tags || '',
        description: item.description || ''
      }));
    return { formatDetected: 'json', servers };
  }

  if (detected === 'ssh_config') {
    return { formatDetected: 'ssh_config', servers: parseSshConfig(trimmed) };
  }

  return { formatDetected: 'csv', servers: parseCsvServers(trimmed) };
}
