import React, { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Play, Pause, RotateCcw, X, Film } from 'lucide-react';

export default function SessionPlayerModal({ isOpen, onClose, logEntry, authFetch }) {
  const containerRef = useRef(null);
  const termRef = useRef(null);
  const eventsRef = useRef([]);
  const timerRef = useRef(null);
  const indexRef = useRef(0);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);

  const stopTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const scheduleNext = (currentSpeed = speed) => {
    stopTimer();
    const events = eventsRef.current;
    const idx = indexRef.current;
    if (idx >= events.length) {
      setPlaying(false);
      return;
    }

    const prevTime = idx === 0 ? 0 : events[idx - 1][0];
    const currTime = events[idx][0];
    const delayMs = Math.max(0, ((currTime - prevTime) * 1000) / currentSpeed);

    timerRef.current = setTimeout(() => {
      if (events[idx][1] === 'o') {
        termRef.current?.write(events[idx][2]);
      }
      indexRef.current = idx + 1;
      scheduleNext(currentSpeed);
    }, Math.min(delayMs, 3000));
  };

  const handleRestart = () => {
    stopTimer();
    indexRef.current = 0;
    termRef.current?.reset();
    setPlaying(true);
    scheduleNext(speed);
  };

  const handleTogglePlay = () => {
    if (playing) {
      stopTimer();
      setPlaying(false);
    } else {
      if (indexRef.current >= eventsRef.current.length) {
        handleRestart();
      } else {
        setPlaying(true);
        scheduleNext(speed);
      }
    }
  };

  useEffect(() => {
    if (!isOpen || !logEntry) return;

    let cancelled = false;
    setLoading(true);
    setError('');
    setPlaying(false);
    stopTimer();
    eventsRef.current = [];
    indexRef.current = 0;

    (async () => {
      try {
        const res = await authFetch(`/api/admin/audit-logs/${logEntry.id}/recording`);
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || 'No se pudo cargar la grabación');
        }
        const text = await res.text();
        if (cancelled) return;

        const lines = text.trim().split('\n').filter(Boolean);
        const header = lines[0] ? JSON.parse(lines[0]) : { width: 80, height: 24 };
        const parsedEvents = lines.slice(1).map(l => JSON.parse(l));
        eventsRef.current = parsedEvents;

        if (termRef.current) {
          termRef.current.dispose();
        }
        if (containerRef.current) {
          const term = new Terminal({
            cols: header.width || 80,
            rows: header.height || 24,
            disableStdin: true,
            cursorBlink: false,
            fontSize: 13,
            fontFamily: "'Fira Code', monospace",
            theme: { background: '#0d1117', foreground: '#c9d1d9' }
          });
          const fit = new FitAddon();
          term.loadAddon(fit);
          term.open(containerRef.current);
          fit.fit();
          termRef.current = term;

          setPlaying(true);
          scheduleNext(speed);
        }
      } catch (err) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      stopTimer();
      if (termRef.current) {
        termRef.current.dispose();
        termRef.current = null;
      }
    };
  }, [isOpen, logEntry?.id]);

  if (!isOpen || !logEntry) return null;

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content admin-modal-content" style={{ maxWidth: '900px' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Film size={18} color="var(--accent-purple)" />
            <div>
              <h3 style={{ margin: 0 }}>Reproducción de Sesión — {logEntry.serverName}</h3>
              <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                Usuario: @{logEntry.username} | {new Date(logEntry.timestamp).toLocaleString()}
              </span>
            </div>
          </div>
          <button className="btn btn-icon" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <button className="btn btn-primary" onClick={handleTogglePlay} disabled={loading || Boolean(error)}>
              {playing ? <><Pause size={13} /> Pausar</> : <><Play size={13} /> Reproducir</>}
            </button>
            <button className="btn" onClick={handleRestart} disabled={loading || Boolean(error)}>
              <RotateCcw size={13} /> Reiniciar
            </button>
            <select
              className="form-select"
              style={{ maxWidth: '110px' }}
              value={speed}
              onChange={(e) => {
                const next = Number(e.target.value);
                setSpeed(next);
                if (playing) scheduleNext(next);
              }}
            >
              <option value={1}>1x</option>
              <option value={2}>2x</option>
              <option value={4}>4x</option>
            </select>
          </div>

          {error ? (
            <div style={{ padding: '24px', textAlign: 'center', color: '#fca5a5' }}>{error}</div>
          ) : (
            <div
              ref={containerRef}
              style={{
                height: '420px',
                background: '#0d1117',
                border: '1px solid var(--border-color)',
                borderRadius: '8px',
                padding: '8px',
                overflow: 'hidden'
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
