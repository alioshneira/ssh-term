import React, { useState, useEffect } from 'react';
import {
  HardDrive,
  X,
  Folder,
  File,
  ArrowUp,
  RefreshCw,
  Download,
  Upload,
  Trash2,
  AlertTriangle,
  FolderPlus
} from 'lucide-react';

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

export default function SftpModal({ isOpen, onClose, server, authFetch, isAdmin = false }) {
  const [currentPath, setCurrentPath] = useState('.');
  const [pathInput, setPathInput] = useState('.');
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [showMkdir, setShowMkdir] = useState(false);
  const [newDirName, setNewDirName] = useState('');

  const loadDir = async (targetPath = '.') => {
    if (!server?.id) return;
    setLoading(true);
    setError('');
    try {
      const res = await authFetch(`/api/servers/${server.id}/sftp/list?path=${encodeURIComponent(targetPath)}`);
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Error listando directorio SFTP');
      } else {
        setCurrentPath(data.path);
        setPathInput(data.path);
        setEntries(data.entries || []);
      }
    } catch (err) {
      setError(`Error de red: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && server?.id) {
      loadDir('.');
    }
  }, [isOpen, server?.id]);

  if (!isOpen || !server) return null;

  const joinPath = (base, name) => {
    if (base === '/') return `/${name}`;
    return `${base.replace(/\/+$/, '')}/${name}`;
  };

  const goParent = () => {
    if (currentPath === '/' || currentPath === '.') return;
    const parts = currentPath.split('/').filter(Boolean);
    parts.pop();
    const parent = parts.length === 0 ? '/' : `/${parts.join('/')}`;
    loadDir(parent);
  };

  const handleDownload = async (entry) => {
    const fullPath = joinPath(currentPath, entry.name);
    try {
      const res = await authFetch(`/api/servers/${server.id}/sftp/download?path=${encodeURIComponent(fullPath)}`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error || 'Error descargando archivo');
        return;
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = entry.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      alert(`Error descargando: ${err.message}`);
    }
  };

  const uploadFileObject = async (file) => {
    if (!file) return;
    if (file.size > 7 * 1024 * 1024) {
      alert('El archivo excede el límite de 7 MB por transferencia directa.');
      return;
    }

    setUploading(true);
    setError('');
    try {
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = reader.result || '';
          const idx = result.indexOf(',');
          resolve(idx >= 0 ? result.slice(idx + 1) : result);
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });

      const remotePath = joinPath(currentPath, file.name);
      const res = await authFetch(`/api/servers/${server.id}/sftp/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ remotePath, contentBase64: base64 })
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Error subiendo archivo');
      } else {
        await loadDir(currentPath);
      }
    } catch (err) {
      setError(`Error subiendo archivo: ${err.message}`);
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (entry) => {
    const fullPath = joinPath(currentPath, entry.name);
    if (!confirm(`¿Eliminar permanentemente ${fullPath}?`)) return;
    try {
      const res = await authFetch(`/api/servers/${server.id}/sftp/rm?path=${encodeURIComponent(fullPath)}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || 'Error eliminando archivo');
      } else {
        await loadDir(currentPath);
      }
    } catch (err) {
      alert(`Error: ${err.message}`);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-content admin-modal-content"
        style={{ maxWidth: '880px' }}
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          if (isAdmin) {
            e.preventDefault();
            setIsDragging(true);
          }
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          if (!isAdmin) return;
          e.preventDefault();
          setIsDragging(false);
          const file = e.dataTransfer.files?.[0];
          if (file) uploadFileObject(file);
        }}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <HardDrive size={20} color="var(--accent-color)" />
            <div>
              <h3 style={{ margin: 0 }}>Explorador SFTP — {server.name}</h3>
              <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                {server.username}@{server.host}:{server.port || 22}
              </span>
            </div>
          </div>
          <button className="btn btn-icon" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body admin-modal-body">
          {/* Barra de ruta y subida */}
          <div style={{ display: 'flex', gap: '8px', marginBottom: '12px', alignItems: 'center' }}>
            <button className="btn" onClick={goParent} disabled={loading || currentPath === '/'} title="Subir un nivel">
              <ArrowUp size={14} />
            </button>
            <input
              type="text"
              className="form-input"
              style={{ fontFamily: 'var(--font-mono)', fontSize: '12px' }}
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') loadDir(pathInput);
              }}
            />
            <button className="btn" onClick={() => loadDir(pathInput)} disabled={loading} title="Refrescar">
              <RefreshCw size={14} />
            </button>

            {isAdmin && (
              <>
                <button
                  type="button"
                  className={`btn ${showMkdir ? 'btn-primary' : ''}`}
                  style={{ whiteSpace: 'nowrap' }}
                  onClick={() => {
                    setShowMkdir(prev => !prev);
                    setNewDirName('');
                  }}
                  title="Crear nuevo directorio"
                >
                  <FolderPlus size={14} />
                  <span>Nueva Carpeta</span>
                </button>

                <label className="btn btn-primary" style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>
                  <Upload size={14} />
                  <span>{uploading ? 'Subiendo...' : 'Subir Archivo'}</span>
                  <input
                    type="file"
                    style={{ display: 'none' }}
                    disabled={uploading}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) uploadFileObject(f);
                      e.target.value = '';
                    }}
                  />
                </label>
              </>
            )}
          </div>

          {isAdmin && showMkdir && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const name = newDirName.trim();
                if (!name || name.includes('/') || name === '..' || name === '.') {
                  setError('Nombre de directorio inválido');
                  return;
                }
                setError('');
                try {
                  const remotePath = joinPath(currentPath, name);
                  const res = await authFetch(`/api/servers/${server.id}/sftp/mkdir`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ remotePath })
                  });
                  const data = await res.json();
                  if (!res.ok) {
                    setError(data.error || 'Error creando directorio');
                  } else {
                    setShowMkdir(false);
                    setNewDirName('');
                    await loadDir(currentPath);
                  }
                } catch (err) {
                  setError(`Error creando directorio: ${err.message}`);
                }
              }}
              style={{
                display: 'flex',
                gap: '8px',
                alignItems: 'center',
                marginBottom: '12px',
                padding: '8px 10px',
                background: 'var(--bg-primary)',
                borderRadius: '6px',
                border: '1px solid var(--border-color)'
              }}
            >
              <FolderPlus size={15} color="var(--accent-blue)" />
              <input
                type="text"
                className="form-input"
                style={{ fontSize: '12px', padding: '4px 8px' }}
                placeholder="Nombre de la nueva carpeta..."
                autoFocus
                value={newDirName}
                onChange={(e) => setNewDirName(e.target.value)}
              />
              <button type="submit" className="btn btn-success" style={{ padding: '4px 10px', fontSize: '12px' }}>
                Crear
              </button>
              <button type="button" className="btn" style={{ padding: '4px 10px', fontSize: '12px' }} onClick={() => setShowMkdir(false)}>
                Cancelar
              </button>
            </form>
          )}

          {isDragging && (
            <div style={{
              border: '2px dashed var(--accent-blue)',
              background: 'rgba(59, 130, 246, 0.1)',
              borderRadius: '8px',
              padding: '20px',
              textAlign: 'center',
              marginBottom: '12px',
              fontSize: '13px',
              color: 'var(--accent-blue)'
            }}>
              Suelta el archivo aquí para subirlo a <code>{currentPath}</code>
            </div>
          )}

          {error && (
            <div style={{
              background: 'rgba(239, 68, 68, 0.12)',
              border: '1px solid rgba(239, 68, 68, 0.35)',
              borderRadius: '8px',
              padding: '10px 12px',
              marginBottom: '12px',
              color: '#fca5a5',
              fontSize: '12px',
              display: 'flex',
              alignItems: 'center',
              gap: '8px'
            }}>
              <AlertTriangle size={15} />
              <span>{error}</span>
            </div>
          )}

          {loading ? (
            <div style={{ textAlign: 'center', padding: '40px', color: 'var(--text-muted)' }}>
              Cargando directorio...
            </div>
          ) : (
            <div className="table-responsive">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Nombre</th>
                    <th>Tamaño</th>
                    <th>Modificado</th>
                    <th style={{ textAlign: 'right' }}>Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.length === 0 ? (
                    <tr>
                      <td colSpan="4" style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '24px' }}>
                        Directorio vacío
                      </td>
                    </tr>
                  ) : (
                    entries.map(entry => (
                      <tr key={entry.name}>
                        <td>
                          {entry.isDir ? (
                            <span
                              style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', color: 'var(--accent-blue)', fontWeight: 500 }}
                              onClick={() => loadDir(joinPath(currentPath, entry.name))}
                            >
                              <Folder size={15} /> {entry.name}/
                            </span>
                          ) : (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                              <File size={14} color="var(--text-muted)" /> {entry.name}
                            </span>
                          )}
                        </td>
                        <td style={{ fontSize: '12px', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
                          {entry.isDir ? '—' : formatBytes(entry.size)}
                        </td>
                        <td style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                          {entry.modifyTime ? new Date(entry.modifyTime).toLocaleString() : '—'}
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: '4px', justifyContent: 'flex-end' }}>
                            {!entry.isDir && (
                              <>
                                <button
                                  className="btn"
                                  style={{ padding: '3px 8px', fontSize: '11px' }}
                                  onClick={() => handleDownload(entry)}
                                  title="Descargar archivo"
                                >
                                  <Download size={12} /> Descargar
                                </button>
                                {isAdmin && (
                                  <button
                                    className="btn btn-icon"
                                    onClick={() => handleDelete(entry)}
                                    title="Eliminar archivo"
                                  >
                                    <Trash2 size={13} color="var(--danger-color)" />
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
