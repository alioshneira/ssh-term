import React, { useState, useEffect } from 'react';
import {
  Box,
  X,
  RefreshCw,
  Terminal,
  FileText,
  Play,
  Square,
  RotateCw,
  AlertTriangle
} from 'lucide-react';

export default function DockerModal({
  isOpen,
  onClose,
  server,
  authFetch,
  isAdmin = false,
  onOpenContainerShell
}) {
  const [containers, setContainers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [stateFilter, setStateFilter] = useState('all'); // 'all' | 'running' | 'exited'
  const [actionLoadingId, setActionLoadingId] = useState(null);

  // Visor de logs
  const [logsContainer, setLogsContainer] = useState(null);
  const [logsContent, setLogsContent] = useState('');
  const [logsLoading, setLogsLoading] = useState(false);

  const fetchContainers = async () => {
    if (!server?.id) return;
    setLoading(true);
    setError('');
    try {
      const res = await authFetch(`/api/servers/${server.id}/docker/containers`);
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Error al obtener contenedores Docker');
        setContainers([]);
      } else {
        setContainers(data.containers || []);
      }
    } catch (err) {
      setError(`Error de red: ${err.message}`);
      setContainers([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && server?.id) {
      setLogsContainer(null);
      setLogsContent('');
      fetchContainers();
    }
  }, [isOpen, server?.id]);

  if (!isOpen || !server) return null;

  const handleViewLogs = async (container) => {
    setLogsContainer(container);
    setLogsLoading(true);
    setLogsContent('Cargando logs...');
    try {
      const res = await authFetch(`/api/servers/${server.id}/docker/containers/${encodeURIComponent(container.id)}/logs?tail=250`);
      const data = await res.json();
      if (!res.ok) {
        setLogsContent(`Error: ${data.error || 'No se pudieron obtener los logs'}`);
      } else {
        setLogsContent(data.logs || '(Sin salida de logs)');
      }
    } catch (err) {
      setLogsContent(`Error de red: ${err.message}`);
    } finally {
      setLogsLoading(false);
    }
  };

  const handleContainerAction = async (container, action) => {
    if ((action === 'stop' || action === 'restart') && !confirm(`¿Confirmas ejecutar "${action}" en el contenedor ${container.name}?`)) {
      return;
    }

    setActionLoadingId(container.id);
    try {
      const res = await authFetch(`/api/servers/${server.id}/docker/containers/${encodeURIComponent(container.id)}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action })
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || `Error al ejecutar ${action}`);
      } else {
        await fetchContainers();
      }
    } catch (err) {
      alert(`Error de red: ${err.message}`);
    } finally {
      setActionLoadingId(null);
    }
  };

  const filtered = containers.filter(c => {
    const q = searchTerm.toLowerCase();
    const matchesQuery =
      (c.name && c.name.toLowerCase().includes(q)) ||
      (c.image && c.image.toLowerCase().includes(q)) ||
      (c.shortId && c.shortId.toLowerCase().includes(q));

    const matchesState =
      stateFilter === 'all' ||
      (stateFilter === 'running' && c.state === 'running') ||
      (stateFilter === 'exited' && c.state !== 'running');

    return matchesQuery && matchesState;
  });

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content admin-modal-content" style={{ maxWidth: '920px' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Box size={20} color="#38bdf8" />
            <div>
              <h3 style={{ margin: 0 }}>Contenedores Docker — {server.name}</h3>
              <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                {server.username}@{server.host}:{server.port || 22}
              </span>
            </div>
          </div>
          <div style={{ display: 'flex', gap: '6px' }}>
            <button className="btn" onClick={fetchContainers} disabled={loading} title="Actualizar lista">
              <RefreshCw size={14} />
              <span>Actualizar</span>
            </button>
            <button className="btn btn-icon" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="modal-body admin-modal-body">
          {logsContainer ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ fontSize: '13px' }}>
                  <strong>Logs de:</strong> <code>{logsContainer.name}</code> ({logsContainer.image})
                </div>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button className="btn" onClick={() => handleViewLogs(logsContainer)} disabled={logsLoading}>
                    <RefreshCw size={13} /> Refrescar
                  </button>
                  <button className="btn" onClick={() => setLogsContainer(null)}>
                    Volver a contenedores
                  </button>
                </div>
              </div>
              <pre style={{
                background: '#090d14',
                border: '1px solid var(--border-color)',
                borderRadius: '8px',
                padding: '12px',
                fontFamily: 'var(--font-mono)',
                fontSize: '12px',
                color: '#d1d5db',
                maxHeight: '420px',
                overflowY: 'auto',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word'
              }}>
                {logsContent}
              </pre>
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', gap: '10px', marginBottom: '14px', flexWrap: 'wrap' }}>
                <input
                  type="text"
                  className="form-input"
                  style={{ maxWidth: '280px' }}
                  placeholder="Buscar por nombre, imagen o ID..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
                <select
                  className="form-select"
                  style={{ maxWidth: '180px' }}
                  value={stateFilter}
                  onChange={(e) => setStateFilter(e.target.value)}
                >
                  <option value="all">Todos ({containers.length})</option>
                  <option value="running">En ejecución ({containers.filter(c => c.state === 'running').length})</option>
                  <option value="exited">Detenidos ({containers.filter(c => c.state !== 'running').length})</option>
                </select>
              </div>

              {error && (
                <div style={{
                  background: 'rgba(239, 68, 68, 0.12)',
                  border: '1px solid rgba(239, 68, 68, 0.35)',
                  borderRadius: '8px',
                  padding: '12px',
                  marginBottom: '12px',
                  color: '#fca5a5',
                  fontSize: '13px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px'
                }}>
                  <AlertTriangle size={16} />
                  <span>{error}</span>
                </div>
              )}

              {loading ? (
                <div style={{ textAlign: 'center', padding: '40px', color: 'var(--text-muted)' }}>
                  Consultando contenedores en {server.host}...
                </div>
              ) : filtered.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '40px', color: 'var(--text-muted)' }}>
                  No se encontraron contenedores Docker.
                </div>
              ) : (
                <div className="table-responsive">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Contenedor</th>
                        <th>Imagen</th>
                        <th>Estado</th>
                        <th>Puertos</th>
                        <th style={{ textAlign: 'right' }}>Acciones</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map(c => {
                        const isRunning = c.state === 'running';
                        const isBusy = actionLoadingId === c.id;
                        return (
                          <tr key={c.id}>
                            <td>
                              <div style={{ fontWeight: 600 }}>{c.name}</div>
                              <div style={{ fontSize: '11px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                                {c.shortId}
                              </div>
                            </td>
                            <td style={{ fontSize: '12px', fontFamily: 'var(--font-mono)' }}>{c.image}</td>
                            <td>
                              <span className={`badge ${isRunning ? 'badge-connected' : 'badge-closed'}`} style={{ fontSize: '11px' }}>
                                {c.status || c.state}
                              </span>
                            </td>
                            <td style={{ fontSize: '11px', color: 'var(--text-secondary)', maxWidth: '180px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {c.ports || '—'}
                            </td>
                            <td>
                              <div style={{ display: 'flex', gap: '4px', justifyContent: 'flex-end' }}>
                                {isRunning && (
                                  <button
                                    className="btn btn-success"
                                    style={{ padding: '4px 8px', fontSize: '11px' }}
                                    onClick={() => {
                                      onOpenContainerShell(server, c);
                                      onClose();
                                    }}
                                    title="Abrir shell interactivo (docker exec)"
                                  >
                                    <Terminal size={12} /> Shell
                                  </button>
                                )}

                                <button
                                  className="btn"
                                  style={{ padding: '4px 8px', fontSize: '11px' }}
                                  onClick={() => handleViewLogs(c)}
                                  title="Ver logs del contenedor"
                                >
                                  <FileText size={12} /> Logs
                                </button>

                                {isAdmin && (
                                  <>
                                    {!isRunning ? (
                                      <button
                                        className="btn btn-primary"
                                        style={{ padding: '4px 8px', fontSize: '11px' }}
                                        disabled={isBusy}
                                        onClick={() => handleContainerAction(c, 'start')}
                                        title="Iniciar contenedor"
                                      >
                                        <Play size={12} />
                                      </button>
                                    ) : (
                                      <>
                                        <button
                                          className="btn"
                                          style={{ padding: '4px 8px', fontSize: '11px' }}
                                          disabled={isBusy}
                                          onClick={() => handleContainerAction(c, 'restart')}
                                          title="Reiniciar contenedor"
                                        >
                                          <RotateCw size={12} />
                                        </button>
                                        <button
                                          className="btn btn-danger"
                                          style={{ padding: '4px 8px', fontSize: '11px' }}
                                          disabled={isBusy}
                                          onClick={() => handleContainerAction(c, 'stop')}
                                          title="Detener contenedor"
                                        >
                                          <Square size={12} />
                                        </button>
                                      </>
                                    )}
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
