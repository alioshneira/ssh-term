import React, { useState, useEffect } from 'react';
import {
  Server,
  Plus,
  Play,
  Edit2,
  Trash2,
  Copy,
  Search,
  ChevronLeft,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  Key,
  Lock,
  Tag,
  Layers,
  List,
  Box,
  HardDrive,
  Activity,
  MoreVertical,
  Upload
} from 'lucide-react';

export default function ServerSidebar({
  isOpen,
  isAdmin = false,
  onToggle,
  servers,
  keys = [],
  authFetch,
  onConnect,
  onAddNew,
  onEdit,
  onDuplicate,
  onDelete,
  onOpenKeyVault,
  onOpenDocker,
  onOpenSftp,
  onOpenCommandPalette,
  onOpenImport
}) {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedTag, setSelectedTag] = useState(null);
  const [viewMode, setViewMode] = useState('grouped'); // 'grouped' | 'flat'
  const [collapsedGroups, setCollapsedGroups] = useState({});
  const [pingStatus, setPingStatus] = useState({}); // { [serverId]: { loading, online, latencyMs } }
  const [openMenuServerId, setOpenMenuServerId] = useState(null);

  useEffect(() => {
    if (!openMenuServerId) return;
    const closeMenu = () => setOpenMenuServerId(null);
    window.addEventListener('click', closeMenu);
    return () => window.removeEventListener('click', closeMenu);
  }, [openMenuServerId]);

  const handlePingServer = async (serverId) => {
    if (!authFetch) return;
    setPingStatus(prev => ({ ...prev, [serverId]: { loading: true } }));
    try {
      const res = await authFetch(`/api/servers/${serverId}/ping`);
      const data = await res.json();
      setPingStatus(prev => ({ ...prev, [serverId]: { loading: false, ...data } }));
    } catch {
      setPingStatus(prev => ({ ...prev, [serverId]: { loading: false, online: false } }));
    }
  };

  // Extraer todos los tags únicos disponibles
  const allTags = Array.from(
    new Set(
      servers.flatMap(s => (Array.isArray(s.tags) ? s.tags : []))
    )
  ).filter(Boolean);

  const filteredServers = servers.filter(s => {
    const term = searchTerm.toLowerCase();
    const matchesSearch =
      (s.name && s.name.toLowerCase().includes(term)) ||
      (s.host && s.host.toLowerCase().includes(term)) ||
      (s.username && s.username.toLowerCase().includes(term)) ||
      (s.group && s.group.toLowerCase().includes(term)) ||
      (s.tags && s.tags.some(t => t.toLowerCase().includes(term)));

    const matchesTag = selectedTag ? (s.tags && s.tags.includes(selectedTag)) : true;

    return matchesSearch && matchesTag;
  });

  // Agrupar servidores por su Grupo de Servidores
  const groupedServers = {};
  filteredServers.forEach(server => {
    const grp = server.group || (server.tags && server.tags[0]) || 'General';
    if (!groupedServers[grp]) {
      groupedServers[grp] = [];
    }
    groupedServers[grp].push(server);
  });

  const toggleGroupCollapse = (groupName) => {
    setCollapsedGroups(prev => ({
      ...prev,
      [groupName]: !prev[groupName]
    }));
  };

  const collapseAllGroups = () => {
    const allCollapsed = {};
    Object.keys(groupedServers).forEach(g => {
      allCollapsed[g] = true;
    });
    setCollapsedGroups(allCollapsed);
  };

  const expandAllGroups = () => {
    setCollapsedGroups({});
  };

  const renderServerCard = (server) => (
    <div key={server.id} className="server-card">
      <div className="server-card-top">
        <span className="server-name">{server.name}</span>
        {viewMode === 'flat' && server.group && (
          <span className="server-group-pill">📁 {server.group}</span>
        )}
      </div>

      {/* Tags y Grupos RBAC del servidor */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', margin: '2px 0' }}>
        {server.groups && server.groups.map(g => (
          <span key={g.id} className="server-tag" style={{ color: 'var(--accent-blue)', borderColor: 'rgba(59, 130, 246, 0.3)' }} title="Grupo de Acceso RBAC">
            👥 {g.name}
          </span>
        ))}
        {server.tags && server.tags.map(t => (
          <span key={t} className="server-tag">
            #{t}
          </span>
        ))}
      </div>

      <div className="server-endpoint">
        {server.authType === 'saved_key' ? (
          <span title={`Usa llave guardada: ${server.keyInfo?.name || 'Key Vault'}`}>
            <Key size={12} color="var(--accent-purple)" style={{ display: 'inline', marginRight: '4px', verticalAlign: '-1px' }} />
          </span>
        ) : server.authType === 'custom_key' ? (
          <Key size={12} style={{ display: 'inline', marginRight: '4px', verticalAlign: '-1px' }} />
        ) : (
          <Lock size={12} style={{ display: 'inline', marginRight: '4px', verticalAlign: '-1px' }} />
        )}
        {server.username}@{server.host}:{server.port || 22}
      </div>

      {server.keyInfo && (
        <div style={{ fontSize: '11px', color: 'var(--accent-purple)', display: 'flex', alignItems: 'center', gap: '3px' }}>
          <Key size={10} /> Llave: {server.keyInfo.name} ({server.keyInfo.keyType})
        </div>
      )}

      {server.description && (
        <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
          {server.description}
        </div>
      )}

      {pingStatus[server.id] && !pingStatus[server.id].loading && (
        <div style={{ fontSize: '10px', color: pingStatus[server.id].online ? 'var(--accent-color)' : 'var(--danger-color)' }}>
          {pingStatus[server.id].online
            ? `● Online (${pingStatus[server.id].latencyMs} ms)`
            : `● Inalcanzable (${pingStatus[server.id].error || 'Offline'})`}
        </div>
      )}

      <div className="server-card-actions">
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          <button
            className="btn btn-icon"
            onClick={() => onOpenDocker?.(server)}
            title="Contenedores Docker del servidor"
          >
            <Box size={14} color="#38bdf8" />
          </button>
          <button
            className="btn btn-icon"
            onClick={() => onOpenSftp?.(server)}
            title="Explorador de archivos SFTP"
          >
            <HardDrive size={14} color="var(--accent-color)" />
          </button>

          <div className="card-menu-wrapper">
            <button
              className="btn btn-icon"
              onClick={(e) => {
                e.stopPropagation();
                setOpenMenuServerId(prev => prev === server.id ? null : server.id);
              }}
              title="Más opciones"
            >
              <MoreVertical size={14} color="var(--text-secondary)" />
            </button>

            {openMenuServerId === server.id && (
              <div className="card-menu-dropdown" onClick={(e) => e.stopPropagation()}>
                <button
                  className="card-menu-item"
                  onClick={() => {
                    setOpenMenuServerId(null);
                    handlePingServer(server.id);
                  }}
                >
                  <Activity size={13} color={pingStatus[server.id]?.online ? 'var(--accent-color)' : 'var(--accent-blue)'} />
                  <span>Comprobar TCP (Ping)</span>
                </button>

                {isAdmin && (
                  <>
                    <button
                      className="card-menu-item"
                      onClick={() => {
                        setOpenMenuServerId(null);
                        onDuplicate(server.id);
                      }}
                    >
                      <Copy size={13} color="var(--accent-blue)" />
                      <span>Duplicar conexión</span>
                    </button>
                    <button
                      className="card-menu-item"
                      onClick={() => {
                        setOpenMenuServerId(null);
                        onEdit(server);
                      }}
                    >
                      <Edit2 size={13} />
                      <span>Editar servidor</span>
                    </button>
                    <button
                      className="card-menu-item danger"
                      onClick={() => {
                        setOpenMenuServerId(null);
                        if (confirm(`¿Eliminar ${server.name}?`)) {
                          onDelete(server.id);
                        }
                      }}
                    >
                      <Trash2 size={13} />
                      <span>Eliminar servidor</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        <button
          className="btn btn-success btn-icon"
          style={{ padding: '5px 10px' }}
          onClick={() => onConnect(server)}
          title="Conectar por SSH"
        >
          <Play size={13} />
        </button>
      </div>
    </div>
  );

  return (
    <aside className={`sidebar ${isOpen ? '' : 'collapsed'}`}>
      <div className="sidebar-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Server size={18} color="var(--accent-blue)" />
          <span style={{ fontWeight: 600, fontSize: '14px' }}>Servidores</span>
          <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>({servers.length})</span>
        </div>
        <div style={{ display: 'flex', gap: '4px' }}>
          {isAdmin && (
            <>
              <button className="btn btn-icon" onClick={onOpenImport} title="Importar servidores (CSV / JSON / SSH Config)">
                <Upload size={15} color="var(--accent-blue)" />
              </button>
              <button className="btn btn-icon" onClick={onOpenKeyVault} title="Gestor de Llaves SSH (Key Vault)">
                <Key size={15} color="var(--accent-purple)" />
              </button>
              <button className="btn btn-icon" onClick={() => onAddNew()} title="Agregar servidor">
                <Plus size={16} />
              </button>
            </>
          )}
          <button className="btn btn-icon" onClick={onToggle} title="Ocultar barra lateral">
            <ChevronLeft size={16} />
          </button>
        </div>
      </div>

      <div className="sidebar-search">
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
          <input
            type="text"
            className="search-input"
            style={{ paddingRight: '46px' }}
            placeholder="Filtrar servidores..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
          {onOpenCommandPalette && (
            <button
              type="button"
              className="kbd-shortcut"
              style={{ position: 'absolute', right: '8px', cursor: 'pointer' }}
              onClick={onOpenCommandPalette}
              title="Abrir paleta de comandos (Ctrl+K)"
            >
              ⌘K
            </button>
          )}
        </div>
      </div>

      {/* Controles de vista: Vista por Grupos / Vista Plana */}
      <div className="sidebar-view-controls">
        <div className="view-mode-toggle">
          <button
            className={`btn-toggle-view ${viewMode === 'grouped' ? 'active' : ''}`}
            onClick={() => setViewMode('grouped')}
            title="Ver servidores agrupados en carpetas"
          >
            <Layers size={13} /> Por Grupos
          </button>
          <button
            className={`btn-toggle-view ${viewMode === 'flat' ? 'active' : ''}`}
            onClick={() => setViewMode('flat')}
            title="Ver lista simple"
          >
            <List size={13} /> Lista
          </button>
        </div>

        {viewMode === 'grouped' && Object.keys(groupedServers).length > 1 && (
          <div style={{ display: 'flex', gap: '4px' }}>
            <button className="btn-link-action" onClick={expandAllGroups} title="Expandir todos los grupos">
              Expandir
            </button>
            <span style={{ color: 'var(--border-color)' }}>|</span>
            <button className="btn-link-action" onClick={collapseAllGroups} title="Colapsar todos los grupos">
              Colapsar
            </button>
          </div>
        )}
      </div>

      {/* Barra de Filtros por Tags */}
      {allTags.length > 0 && (
        <div className="tag-filter-container">
          <button
            className={`tag-filter-btn ${selectedTag === null ? 'active' : ''}`}
            onClick={() => setSelectedTag(null)}
          >
            Todos ({servers.length})
          </button>
          {allTags.map(tag => (
            <button
              key={tag}
              className={`tag-filter-btn ${selectedTag === tag ? 'active' : ''}`}
              onClick={() => setSelectedTag(prev => prev === tag ? null : tag)}
            >
              #{tag}
            </button>
          ))}
        </div>
      )}

      <div className="server-list">
        {filteredServers.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '32px 12px', color: 'var(--text-muted)', fontSize: '13px' }}>
            {servers.length === 0 ? (
              <>
                <p>{isAdmin ? 'No tienes servidores guardados.' : 'No tienes servidores asignados aún. Contacta al administrador.'}</p>
                {isAdmin && (
                  <button
                    className="btn btn-primary"
                    style={{ marginTop: '12px', fontSize: '12px' }}
                    onClick={() => onAddNew()}
                  >
                    <Plus size={14} /> Agregar Servidor
                  </button>
                )}
              </>
            ) : (
              <p>No hay servidores que coincidan con el filtro.</p>
            )}
          </div>
        ) : viewMode === 'grouped' ? (
          /* VISTA POR GRUPOS DE SERVIDORES (ACORDEÓN / CARPETAS) */
          Object.entries(groupedServers).map(([groupName, groupServers]) => {
            const isCollapsed = Boolean(collapsedGroups[groupName]);

            return (
              <div key={groupName} className="server-group-section">
                <div
                  className="server-group-header"
                  onClick={() => toggleGroupCollapse(groupName)}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', overflow: 'hidden' }}>
                    {isCollapsed ? (
                      <ChevronRight size={14} color="var(--text-muted)" />
                    ) : (
                      <ChevronDown size={14} color="var(--text-muted)" />
                    )}
                    {isCollapsed ? (
                      <Folder size={15} color="var(--accent-blue)" />
                    ) : (
                      <FolderOpen size={15} color="var(--accent-blue)" />
                    )}
                    <span className="server-group-title">{groupName}</span>
                    <span className="server-group-count">{groupServers.length}</span>
                  </div>

                  {isAdmin && (
                    <button
                      className="btn btn-icon btn-add-in-group"
                      onClick={(e) => {
                        e.stopPropagation();
                        onAddNew(groupName);
                      }}
                      title={`Agregar nuevo servidor en el grupo '${groupName}'`}
                    >
                      <Plus size={13} />
                    </button>
                  )}
                </div>

                {!isCollapsed && (
                  <div className="server-group-items">
                    {groupServers.map(server => renderServerCard(server))}
                  </div>
                )}
              </div>
            );
          })
        ) : (
          /* VISTA PLANA */
          filteredServers.map(server => renderServerCard(server))
        )}
      </div>
    </aside>
  );
}
