import React, { useState, useEffect, useMemo } from 'react';
import {
  Search,
  Terminal,
  Box,
  HardDrive,
  Sun,
  Moon,
  Shield,
  History,
  Key,
  Plus,
  CornerDownLeft
} from 'lucide-react';

export default function CommandPaletteModal({
  isOpen,
  onClose,
  servers = [],
  sessions = [],
  isAdmin = false,
  uiTheme = 'dark',
  onToggleTheme,
  onConnect,
  onOpenDocker,
  onOpenSftp,
  onSelectSession,
  onOpenAdmin,
  onOpenHistory,
  onOpenKeyVault,
  onAddNewServer
}) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIndex(0);
    }
  }, [isOpen]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = [];

    // 1. Pestañas abiertas
    sessions.forEach(s => {
      if (!q || s.title.toLowerCase().includes(q)) {
        list.push({
          id: `tab-${s.id}`,
          category: 'Pestaña abierta',
          label: s.title,
          sublabel: `${s.serverConfig.username}@${s.serverConfig.host}`,
          icon: <Terminal size={14} color="var(--accent-color)" />,
          run: () => onSelectSession(s.id)
        });
      }
    });

    // 2. Servidores autorizados
    servers.forEach(srv => {
      const hay = `${srv.name} ${srv.host} ${srv.username} ${srv.group || ''} ${(srv.tags || []).join(' ')}`.toLowerCase();
      if (!q || hay.includes(q)) {
        list.push({
          id: `srv-${srv.id}`,
          category: srv.group || 'Servidor',
          label: `Conectar a ${srv.name}`,
          sublabel: `${srv.username}@${srv.host}:${srv.port || 22}`,
          icon: <Terminal size={14} color="var(--accent-blue)" />,
          server: srv,
          run: () => onConnect(srv)
        });
      }
    });

    // 3. Acciones rápidas globales
    const actions = [
      {
        id: 'act-theme',
        category: 'Apariencia',
        label: uiTheme === 'dark' ? 'Cambiar a Modo Claro' : 'Cambiar a Modo Oscuro',
        sublabel: 'Alternar tema de la interfaz',
        icon: uiTheme === 'dark' ? <Sun size={14} color="#f59e0b" /> : <Moon size={14} color="var(--accent-blue)" />,
        run: () => onToggleTheme()
      },
      {
        id: 'act-history',
        category: 'Navegación',
        label: 'Mi Historial de Sesiones',
        sublabel: 'Ver conexiones recientes',
        icon: <History size={14} />,
        run: () => onOpenHistory()
      }
    ];

    if (isAdmin) {
      actions.push(
        {
          id: 'act-new-srv',
          category: 'Administración',
          label: 'Agregar Nuevo Servidor',
          sublabel: 'Registrar nueva conexión SSH',
          icon: <Plus size={14} color="var(--accent-color)" />,
          run: () => onAddNewServer()
        },
        {
          id: 'act-keys',
          category: 'Administración',
          label: 'Abrir Key Vault',
          sublabel: 'Gestionar llaves privadas SSH',
          icon: <Key size={14} color="var(--accent-purple)" />,
          run: () => onOpenKeyVault()
        },
        {
          id: 'act-admin',
          category: 'Administración',
          label: 'Panel de Administración RBAC',
          sublabel: 'Usuarios, grupos y auditoría',
          icon: <Shield size={14} color="var(--accent-blue)" />,
          run: () => onOpenAdmin()
        }
      );
    }

    actions.forEach(a => {
      if (!q || `${a.label} ${a.sublabel} ${a.category}`.toLowerCase().includes(q)) {
        list.push(a);
      }
    });

    return list;
  }, [query, servers, sessions, isAdmin, uiTheme]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  if (!isOpen) return null;

  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex(prev => (items.length > 0 ? (prev + 1) % items.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex(prev => (items.length > 0 ? (prev - 1 + items.length) % items.length : 0));
    } else if (e.key === 'Enter' && items[selectedIndex]) {
      e.preventDefault();
      items[selectedIndex].run();
      onClose();
    }
  };

  return (
    <div className="cmd-palette-backdrop" onClick={onClose}>
      <div className="cmd-palette" onClick={(e) => e.stopPropagation()}>
        <div className="cmd-palette-header">
          <Search size={16} color="var(--text-muted)" />
          <input
            type="text"
            className="cmd-palette-input"
            placeholder="Buscar servidor, pestaña o acción..."
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
          />
          <span className="kbd-shortcut">ESC</span>
        </div>

        <div className="cmd-palette-list">
          {items.length === 0 ? (
            <div style={{ padding: '24px', textAlign: 'center', fontSize: '13px', color: 'var(--text-muted)' }}>
              No se encontraron coincidencias.
            </div>
          ) : (
            items.map((item, idx) => (
              <div
                key={item.id}
                className={`cmd-palette-item ${idx === selectedIndex ? 'selected' : ''}`}
                onMouseEnter={() => setSelectedIndex(idx)}
                onClick={() => {
                  item.run();
                  onClose();
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                  {item.icon}
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {item.label}
                    </div>
                    <div style={{ fontSize: '11px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                      {item.sublabel}
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                  {item.server && (
                    <>
                      <button
                        type="button"
                        className="btn btn-icon"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenDocker(item.server);
                          onClose();
                        }}
                        title="Contenedores Docker"
                      >
                        <Box size={13} color="#38bdf8" />
                      </button>
                      <button
                        type="button"
                        className="btn btn-icon"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenSftp(item.server);
                          onClose();
                        }}
                        title="Explorador SFTP"
                      >
                        <HardDrive size={13} color="var(--accent-color)" />
                      </button>
                    </>
                  )}
                  <span style={{ fontSize: '10px', color: 'var(--text-muted)' }}>{item.category}</span>
                  {idx === selectedIndex && <CornerDownLeft size={12} color="var(--text-muted)" />}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
