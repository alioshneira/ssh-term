import React, { useState, useEffect } from 'react';
import {
  Upload,
  X,
  Download,
  FileText,
  CheckCircle2,
  AlertTriangle,
  Key
} from 'lucide-react';
import { parseServerImportText } from '../utils/serverImportParser.mjs';

const SAMPLE_CSV = `name,host,port,username,group,tags,description
Web Prod 01,10.0.1.10,22,deploy,Producción,"Producción;Web",Servidor Nginx principal
DB Replica,10.0.1.25,22,postgres,Bases de Datos,"Bases de Datos;SQL",Réplica PostgreSQL`;

const SAMPLE_JSON = JSON.stringify([
  {
    name: 'App Server 01',
    host: '10.0.2.15',
    port: 22,
    username: 'ubuntu',
    group: 'Producción',
    tags: ['Producción', 'API'],
    description: 'Microservicios Node.js'
  }
], null, 2);

export default function ImportServersModal({
  isOpen,
  onClose,
  authFetch,
  keys = [],
  existingGroups = [],
  onImported
}) {
  const [rawText, setRawText] = useState('');
  const [format, setFormat] = useState('auto');
  const [parsedServers, setParsedServers] = useState([]);
  const [selectedIndices, setSelectedIndices] = useState(new Set());
  const [detectedFormat, setDetectedFormat] = useState('');
  const [parseError, setParseError] = useState('');

  const [defaultGroup, setDefaultGroup] = useState('General');
  const [defaultAuthType, setDefaultAuthType] = useState(keys.length > 0 ? 'saved_key' : 'password');
  const [defaultKeyId, setDefaultKeyId] = useState(keys.length > 0 ? keys[0].id : '');
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setRawText('');
      setFormat('auto');
      setParsedServers([]);
      setSelectedIndices(new Set());
      setDetectedFormat('');
      setParseError('');
      setDefaultAuthType(keys.length > 0 ? 'saved_key' : 'password');
      setDefaultKeyId(keys.length > 0 ? keys[0].id : '');
    }
  }, [isOpen, keys]);

  useEffect(() => {
    if (!rawText.trim()) {
      setParsedServers([]);
      setSelectedIndices(new Set());
      setDetectedFormat('');
      setParseError('');
      return;
    }

    try {
      const { formatDetected, servers } = parseServerImportText(rawText, format);
      setDetectedFormat(formatDetected);
      setParsedServers(servers);
      setSelectedIndices(new Set(servers.map((_, idx) => idx)));
      setParseError('');
    } catch (err) {
      setParsedServers([]);
      setSelectedIndices(new Set());
      setParseError(`Error al leer el formato: ${err.message}`);
    }
  }, [rawText, format]);

  if (!isOpen) return null;

  const handleFileUpload = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      setRawText(String(e.target?.result || ''));
    };
    reader.readAsText(file);
  };

  const downloadTemplate = (type) => {
    const content = type === 'csv' ? SAMPLE_CSV : SAMPLE_JSON;
    const mime = type === 'csv' ? 'text/csv;charset=utf-8;' : 'application/json';
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `plantilla-servidores.${type}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportSubmit = async () => {
    const toImport = parsedServers.filter((_, idx) => selectedIndices.has(idx));
    if (toImport.length === 0) return;

    setImporting(true);
    setParseError('');
    try {
      const res = await authFetch('/api/servers/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          servers: toImport,
          defaultGroup,
          defaultAuthType,
          defaultKeyId
        })
      });
      const data = await res.json();
      if (!res.ok) {
        setParseError(data.error || 'Error importando servidores');
      } else {
        onImported?.(data.servers);
        onClose();
      }
    } catch (err) {
      setParseError(`Error de red: ${err.message}`);
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content admin-modal-content" style={{ maxWidth: '860px' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Upload size={19} color="var(--accent-blue)" />
            <div>
              <h3 style={{ margin: 0 }}>Importar Servidores</h3>
              <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                Soporta CSV, JSON o archivo ~/.ssh/config
              </span>
            </div>
          </div>
          <button className="btn btn-icon" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body admin-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {/* Controles superiores: archivo, formato y plantillas */}
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
              <label className="btn btn-primary" style={{ cursor: 'pointer' }}>
                <FileText size={14} />
                <span>Cargar archivo</span>
                <input
                  type="file"
                  accept=".csv,.json,.txt,.conf,.config,*"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleFileUpload(f);
                    e.target.value = '';
                  }}
                />
              </label>

              <select
                className="form-select"
                style={{ maxWidth: '180px' }}
                value={format}
                onChange={(e) => setFormat(e.target.value)}
              >
                <option value="auto">Formato: Auto-detectar</option>
                <option value="csv">CSV</option>
                <option value="json">JSON</option>
                <option value="ssh_config">SSH Config (~/.ssh/config)</option>
              </select>
            </div>

            <div style={{ display: 'flex', gap: '6px' }}>
              <button type="button" className="btn" onClick={() => downloadTemplate('csv')}>
                <Download size={13} /> Plantilla CSV
              </button>
              <button type="button" className="btn" onClick={() => downloadTemplate('json')}>
                <Download size={13} /> Plantilla JSON
              </button>
            </div>
          </div>

          <textarea
            className="form-textarea"
            rows={5}
            style={{ fontFamily: 'var(--font-mono)', fontSize: '12px' }}
            placeholder="Pega aquí el contenido de tu CSV, JSON o ~/.ssh/config (o carga un archivo arriba)..."
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
          />

          {/* Valores por defecto en lote */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px' }}>
            <div className="form-group">
              <label>Grupo por defecto (si no viene en el archivo)</label>
              <input
                type="text"
                className="form-input"
                list="import-group-suggestions"
                value={defaultGroup}
                onChange={(e) => setDefaultGroup(e.target.value)}
              />
              <datalist id="import-group-suggestions">
                {existingGroups.map(g => <option key={g} value={g} />)}
              </datalist>
            </div>

            <div className="form-group">
              <label>Autenticación por defecto</label>
              <select
                className="form-select"
                value={defaultAuthType}
                onChange={(e) => setDefaultAuthType(e.target.value)}
              >
                <option value="password">Contraseña</option>
                <option value="saved_key">Llave del Key Vault</option>
              </select>
            </div>

            {defaultAuthType === 'saved_key' && (
              <div className="form-group">
                <label>Llave compartida (Key Vault)</label>
                <select
                  className="form-select"
                  value={defaultKeyId}
                  onChange={(e) => setDefaultKeyId(e.target.value)}
                >
                  {keys.length === 0 ? (
                    <option value="">Sin llaves disponibles</option>
                  ) : (
                    keys.map(k => (
                      <option key={k.id} value={k.id}>{k.name} ({k.keyType})</option>
                    ))
                  )}
                </select>
              </div>
            )}
          </div>

          {parseError && (
            <div style={{
              background: 'rgba(239, 68, 68, 0.12)',
              border: '1px solid rgba(239, 68, 68, 0.35)',
              borderRadius: '8px',
              padding: '10px 12px',
              color: '#fca5a5',
              fontSize: '12px',
              display: 'flex',
              alignItems: 'center',
              gap: '8px'
            }}>
              <AlertTriangle size={15} />
              <span>{parseError}</span>
            </div>
          )}

          {/* Vista previa */}
          {parsedServers.length > 0 && (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px', fontSize: '12px' }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--accent-color)' }}>
                  <CheckCircle2 size={14} />
                  <strong>{parsedServers.length}</strong> servidores detectados (formato: <code>{detectedFormat}</code>)
                </span>
                <span style={{ color: 'var(--text-muted)' }}>
                  Seleccionados: {selectedIndices.size}
                </span>
              </div>

              <div className="table-responsive" style={{ maxHeight: '220px' }}>
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th style={{ width: '32px' }}>
                        <input
                          type="checkbox"
                          checked={selectedIndices.size === parsedServers.length}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedIndices(new Set(parsedServers.map((_, idx) => idx)));
                            } else {
                              setSelectedIndices(new Set());
                            }
                          }}
                        />
                      </th>
                      <th>Nombre</th>
                      <th>Host</th>
                      <th>Puerto</th>
                      <th>Usuario</th>
                      <th>Grupo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsedServers.map((srv, idx) => (
                      <tr key={`${srv.host}-${idx}`}>
                        <td>
                          <input
                            type="checkbox"
                            checked={selectedIndices.has(idx)}
                            onChange={(e) => {
                              const next = new Set(selectedIndices);
                              if (e.target.checked) next.add(idx);
                              else next.delete(idx);
                              setSelectedIndices(next);
                            }}
                          />
                        </td>
                        <td>{srv.name}</td>
                        <td style={{ fontFamily: 'var(--font-mono)', fontSize: '12px' }}>{srv.host}</td>
                        <td>{srv.port}</td>
                        <td style={{ fontFamily: 'var(--font-mono)', fontSize: '12px' }}>{srv.username}</td>
                        <td>{srv.group || defaultGroup}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={importing || selectedIndices.size === 0}
            onClick={handleImportSubmit}
          >
            <Upload size={14} />
            <span>{importing ? 'Importando...' : `Importar ${selectedIndices.size} servidor(es)`}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
