// Two small windows: Models (what can run, and through what) and the box that starts Clippy.
import React, { useState, useEffect, useCallback } from 'react';

import { harness } from './bridge';
import { Face, Button, Hint, StatusBar, ListView } from './xpui';

// ------------------------------------------------------------------ Models

const TIER = { fast: 'Fast', balanced: 'Balanced', frontier: 'Strong' };

export function ModelsApp() {
  const [models, setModels] = useState(null);
  const [engines, setEngines] = useState(null);
  const load = useCallback(refresh => {
    setModels(null);
    harness.models(refresh).then(setModels);
    harness.engines().then(setEngines);
  }, []);
  useEffect(() => load(false), [load]);
  const claude = engines && engines.claude;
  return (
    <Face>
      <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0 }}>
        <Hint>Every model runs through Claude Code, on the sign-in Claude Code already has on this PC. Nothing here holds a key or signs in anywhere.</Hint>
        <ListView style={{ flex: 1 }}>
          <table>
            <thead>
              <tr>
                <th style={{ width: '42%' }}>Model</th>
                <th style={{ width: '20%' }}>Used as</th>
                <th style={{ width: '38%' }}>Access</th>
              </tr>
            </thead>
            <tbody>
              {(models || []).map(m => (
                <tr key={m.id}>
                  <td title={m.model}>{m.label}</td>
                  <td>{TIER[m.tier] || 'On request'}</td>
                  <td>{m.note}</td>
                </tr>
              ))}
              {!models && (
                <tr>
                  <td colSpan={3}>Looking for models...</td>
                </tr>
              )}
            </tbody>
          </table>
        </ListView>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <Hint style={{ flex: 1 }}>
            {claude && !claude.found
              ? 'Claude Code was not found. Install it and sign in, or put its full path under "claudePath" in apps.json, then restart.'
              : 'If your sign-in names models differently, list them under "models" in apps.json and restart.'}
          </Hint>
          <Button onClick={() => load(true)}>Refresh</Button>
        </div>
      </div>
      <StatusBar>
        <div className="cell grow" title={claude ? claude.path : ''}>
          {claude ? `Claude Code: ${claude.found ? claude.path : 'not found'}` : ''}
        </div>
        <div className="sep" />
        <div className="cell" title="How a task decides what it may do without asking. Set in apps.json.">
          {engines ? `Permission mode: ${engines.permissionMode}` : ''}
        </div>
        <div className="sep" />
        <div className="cell" title="Whether tasks load the MCP servers set up for Claude Code on this PC. Set in apps.json.">
          {engines ? `MCP servers: ${engines.mcpServers === 'claude-code' ? "Claude Code's" : 'none'}` : ''}
        </div>
      </StatusBar>
    </Face>
  );
}

// ------------------------------------------------------------------ Clippy

// Clippy is a program of his own, on the real desktop. This box starts him and says so.
export function ClippyApp({ onClose }) {
  const [state, setState] = useState({ done: false, error: '' });
  useEffect(() => {
    let alive = true;
    harness.clippy.start().then(r => alive && setState({ done: true, error: (r && r.error) || '' }));
    return () => {
      alive = false;
    };
  }, []);
  return (
    <Face style={{ position: 'relative', inset: 'auto', width: 360 }}>
      <div style={{ padding: '14px 16px 6px', lineHeight: 1.5 }}>
        {!state.done && 'Starting Clippy...'}
        {state.done && !state.error && 'Clippy is on your Windows desktop, outside this window. Double-click him to chat, or right-click him for his menu.'}
        {state.error && <span style={{ color: '#b00020' }}>{state.error}</span>}
      </div>
      <div style={{ display: 'flex', justifyContent: 'center', padding: '8px 0 12px' }}>
        <Button onClick={onClose}>OK</Button>
      </div>
    </Face>
  );
}
