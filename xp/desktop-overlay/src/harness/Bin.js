// The Recycle Bin, and the small dialog used for questions.
//
// Two kinds of things land in the bin: files and folders deleted from the desktop (really moved to data\recycle,
// and really deleted only when the bin is emptied), and program icons taken off the desktop (the program itself
// is untouched; restoring puts its icon back).
import React, { useState, useEffect, useCallback, useRef } from 'react';
import styled from 'styled-components';

import { harness, desktop, isTextFile } from './bridge';
import { Face, Button, Input, StatusBar, Pane, Card, PaneLink } from './xpui';
import folderIcon from 'assets/windowsIcons/318(48x48).png';
import textIcon from 'assets/windowsIcons/327(32x32).png';
import otherIcon from 'assets/windowsIcons/ie-paper.png';
import question from 'assets/windowsIcons/747(32x32).png';

const BIN = '\u0000bin'; // the "folder" name used to say the bin changed

export const binChanged = () => desktop.filesChanged(BIN);
export const isBinEvent = folder => folder === BIN;

export function RecycleBin() {
  const [files, setFiles] = useState([]);
  const [layout, setLayout] = useState(desktop.layout);
  const [sel, setSel] = useState(null);

  const load = useCallback(() => harness.bin.list().then(list => setFiles(Array.isArray(list) ? list : [])), []);
  useEffect(() => {
    load();
    const off1 = desktop.onFilesChanged(load);
    const off2 = desktop.onLayout(setLayout);
    return () => {
      off1();
      off2();
    };
  }, [load]);

  const programs = layout.binned.map(key => layout.catalog.find(p => p.key === key)).filter(Boolean);
  const rows = [
    ...programs.map(p => ({ id: `p:${p.key}`, program: p.key, name: p.title, icon: p.icon, kind: 'Program icon', from: 'Desktop' })),
    ...files.map(f => ({ id: `f:${f.id}`, file: f.id, name: f.name, icon: f.kind === 'folder' ? folderIcon : isTextFile(f.name) ? textIcon : otherIcon, kind: f.kind === 'folder' ? 'File Folder' : 'File', from: f.from ? `Desktop\\${f.from.replace(/\//g, '\\')}` : 'Desktop', at: f.at })),
  ];
  const picked = rows.find(r => r.id === sel);

  const restore = row => {
    if (row.program) return desktop.program('restore', row.program);
    return harness.bin.restore(row.file).then(r => {
      if (r && r.error) desktop.open('error', { message: r.error });
      else desktop.filesChanged((r && r.folder) || '');
      binChanged();
    });
  };
  const forget = row => {
    if (row.program) return desktop.program('forget', row.program);
    return desktop.ask({
      title: 'Confirm File Delete',
      message: `Are you sure you want to delete "${row.name}" for good? This cannot be undone.`,
      ok: 'Delete',
      onOk: () => harness.bin.purge(row.file).then(binChanged),
    });
  };
  const empty = () =>
    desktop.ask({
      title: 'Confirm Multiple File Delete',
      message: `Are you sure you want to delete ${rows.length === 1 ? 'this item' : `these ${rows.length} items`} for good? Files cannot be brought back. Programs are not uninstalled; only their icons leave the bin.`,
      ok: 'Delete',
      onOk: () => {
        desktop.program('forget-all');
        harness.bin.empty().then(binChanged);
      },
    });
  const menu = (e, row) => {
    setSel(row.id);
    desktop.menu(e, [{ label: 'Restore', bold: true, onClick: () => restore(row) }, '-', { label: row.program ? 'Remove from the Bin' : 'Delete', onClick: () => forget(row) }]);
  };

  return (
    <Face>
      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <Pane width={184}>
          <Card>
            <div className="card__head">Recycle Bin Tasks</div>
            <div className="card__body">
              <PaneLink disabled={!rows.length} onClick={empty}>
                Empty the Recycle Bin
              </PaneLink>
              <PaneLink disabled={!rows.length} onClick={() => rows.forEach(restore)}>
                Restore all items
              </PaneLink>
              <PaneLink disabled={!picked} onClick={() => picked && restore(picked)}>
                Restore this item
              </PaneLink>
            </div>
          </Card>
          <Card>
            <div className="card__head">Details</div>
            <div className="card__body">
              {!picked && 'Things you delete from the desktop wait here. Drag an icon onto the Recycle Bin, or right-click it and choose Delete.'}
              {picked && (
                <>
                  <b style={{ wordBreak: 'break-all' }}>{picked.name}</b>
                  <div>{picked.kind}</div>
                  <div>From: {picked.from}</div>
                  {picked.at ? <div>Deleted: {new Date(picked.at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</div> : null}
                </>
              )}
            </div>
          </Card>
        </Pane>
        <Grid onMouseDown={e => e.target === e.currentTarget && setSel(null)}>
          {rows.length === 0 && <div className="note">The Recycle Bin is empty.</div>}
          {rows.map(r => (
            <div key={r.id} className={`item ${sel === r.id ? 'sel' : ''}`} onMouseDown={() => setSel(r.id)} onDoubleClick={() => restore(r)} onContextMenu={e => menu(e, r)} title="Double-click to restore">
              <img src={r.icon} alt="" draggable={false} />
              <span>{r.name}</span>
            </div>
          ))}
        </Grid>
      </div>
      <StatusBar>
        <div className="cell grow">
          {rows.length} object{rows.length === 1 ? '' : 's'}
        </div>
      </StatusBar>
    </Face>
  );
}

const Grid = styled.div`
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  background: #fff;
  padding: 10px 12px;
  display: flex;
  flex-wrap: wrap;
  align-content: flex-start;
  gap: 8px 10px;
  .note {
    color: #7a7a7a;
    width: 100%;
  }
  .item {
    width: 86px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    padding: 4px 2px;
    text-align: center;
    line-height: 1.25;
    word-break: break-word;
  }
  .item img {
    width: 32px;
    height: 32px;
    object-fit: contain;
    opacity: 0.75;
  }
  .item span {
    padding: 0 2px;
  }
  .item.sel span {
    background: #316ac5;
    color: #fff;
  }
`;

/** A question or a one-line prompt: desktop.ask({ title, message, label?, value?, ok?, onOk(text) }). */
export function AskBox({ onClose, message, label, value, ok, onOk }) {
  const input = useRef(null);
  useEffect(() => {
    if (input.current) input.current.select();
  }, []);
  const yes = () => {
    const text = input.current ? input.current.value.trim() : '';
    if (label && !text) return;
    onClose();
    if (onOk) onOk(text);
  };
  return (
    <Ask>
      <div className="top">
        <img src={question} alt="" />
        <div className="msg">{message}</div>
      </div>
      {label && (
        <div className="field">
          <span>{label}</span>
          <Input
            ref={input}
            defaultValue={value || ''}
            spellCheck={false}
            onKeyDown={e => {
              if (e.key === 'Enter') yes();
              if (e.key === 'Escape') onClose();
            }}
          />
        </div>
      )}
      <div className="buttons">
        <Button onClick={yes}>{ok || 'OK'}</Button>
        <Button onClick={onClose}>Cancel</Button>
      </div>
    </Ask>
  );
}

const Ask = styled.div`
  width: 380px;
  background: #ece9d8;
  font-family: Tahoma, sans-serif;
  font-size: 11px;
  padding: 14px 14px 10px;
  box-sizing: border-box;
  .top {
    display: flex;
    gap: 12px;
    align-items: flex-start;
  }
  .top img {
    width: 32px;
    height: 32px;
  }
  .msg {
    line-height: 1.5;
    padding-top: 2px;
  }
  .field {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 12px 0 0 44px;
  }
  .field input {
    flex: 1;
    user-select: text;
  }
  .buttons {
    display: flex;
    justify-content: center;
    gap: 8px;
    margin-top: 14px;
  }
`;
