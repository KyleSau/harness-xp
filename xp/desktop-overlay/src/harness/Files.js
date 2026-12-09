// The XP desktop's own files and folders. They are real: the desktop is a folder on disk, so a text document made
// here can be opened by a task, and a folder can be handed to one to work in.
import React, { useState, useEffect, useRef, useCallback } from 'react';
import styled from 'styled-components';

import { harness, desktop, isTextFile } from './bridge';
import { Face, StatusBar, Pane, Card, PaneLink } from './xpui';
import folderIcon from 'assets/windowsIcons/318(48x48).png';
import textIcon from 'assets/windowsIcons/327(32x32).png';
import otherIcon from 'assets/windowsIcons/ie-paper.png';

export const iconForEntry = e => (e.kind === 'folder' ? folderIcon : isTextFile(e.name) ? textIcon : otherIcon);
export const parentOf = p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

const say = message => desktop.open('error', { message });

export function openEntry(e) {
  if (e.kind === 'folder') desktop.open('folder', { path: e.path });
  else if (isTextFile(e.name)) desktop.open('notepad', { file: e.path, name: e.name });
  else harness.files.reveal(e.path);
}

export function createIn(folder, kind) {
  harness.files.create(folder, kind).then(r => {
    if (!r || r.error) say((r && r.error) || 'Could not create it.');
    else desktop.filesChanged(folder, { rename: r.path }); // like Windows: the new item is ready to be named
  });
}

export function renameEntry(e, name) {
  const folder = parentOf(e.path);
  if (!name || name === e.name) return desktop.filesChanged(folder);
  return harness.files.rename(e.path, name).then(r => {
    if (r && r.error) say(r.error);
    desktop.filesChanged(folder);
  });
}

function startTaskIn(rel) {
  harness.files.where(rel).then(dir => dir && desktop.open('task', { folder: dir }));
}

/** Right-click on a file or folder. */
export const entryMenu = (e, startRename) => [
  { label: 'Open', bold: true, onClick: () => openEntry(e) },
  { label: 'Show in Windows', onClick: () => harness.files.reveal(e.path) },
  ...(e.kind === 'folder' ? [{ label: 'Start a Task in This Folder', onClick: () => startTaskIn(e.path) }] : []),
  '-',
  { label: 'Delete', onClick: () => harness.files.remove(e.path).then(r => (r && r.error ? say(r.error) : desktop.filesChanged(parentOf(e.path)))) },
  { label: 'Rename', onClick: startRename },
];

/** Right-click on the empty part of the desktop or of a folder window. */
export const folderMenu = folder => [
  { label: 'Refresh', onClick: () => desktop.filesChanged(folder) },
  '-',
  {
    label: 'New',
    items: [
      { label: 'Folder', onClick: () => createIn(folder, 'folder') },
      { label: 'Text Document', onClick: () => createIn(folder, 'file') },
    ],
  },
  '-',
  { label: 'Start a Task in This Folder', onClick: () => startTaskIn(folder) },
  { label: 'Open This Folder in Windows', onClick: () => harness.files.reveal(folder) },
];

/** The edit box an icon's name turns into. The extension is left out of the selection, as in Windows. */
export function NameEdit({ value, onDone, dark }) {
  const ref = useRef(null);
  const done = useRef(false);
  useEffect(() => {
    const el = ref.current;
    el.focus();
    const dot = value.lastIndexOf('.');
    el.setSelectionRange(0, dot > 0 ? dot : value.length);
  }, [value]);
  const finish = v => {
    if (done.current) return;
    done.current = true;
    onDone(v);
  };
  return (
    <NameInput
      ref={ref}
      defaultValue={value}
      dark={dark}
      spellCheck={false}
      onMouseDown={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()}
      onBlur={e => finish(e.target.value.trim())}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(e.target.value.trim());
        if (e.key === 'Escape') finish(null);
      }}
    />
  );
}

const NameInput = styled.input`
  width: 100%;
  min-width: 60px;
  box-sizing: border-box;
  border: 1px solid #000;
  background: #fff;
  color: #000;
  font-family: Tahoma, sans-serif;
  font-size: ${({ dark }) => (dark ? 11 : 11)}px;
  text-align: center;
  padding: 0 2px;
  outline: none;
  user-select: text;
`;

// ------------------------------------------------------------------ a folder window

export function FolderApp({ path: first = '' }) {
  const [path, setPath] = useState(first);
  const [entries, setEntries] = useState([]);
  const [error, setError] = useState('');
  const [sel, setSel] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const here = useRef(path);
  here.current = path;

  const load = useCallback((p, hint) => {
    harness.files.list(p).then(r => {
      if (here.current !== p) return;
      if (!r || r.error) {
        setEntries([]);
        setError((r && r.error) || 'This folder could not be read.');
        return;
      }
      setError('');
      setEntries(r.entries);
      if (hint && hint.rename) {
        setSel(hint.rename);
        setRenaming(hint.rename);
      }
    });
  }, []);

  useEffect(() => {
    setSel(null);
    setRenaming(null);
    load(path);
  }, [path, load]);
  useEffect(() => desktop.onFilesChanged((folder, hint) => folder === here.current && load(folder, hint)), [load]);

  const shown = path ? `Desktop\\${path.replace(/\//g, '\\')}` : 'Desktop';
  const picked = entries.find(e => e.path === sel);
  return (
    <Face>
      <Address>
        <span className="label">Address</span>
        <div className="box">{shown}</div>
      </Address>
      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <Pane width={184}>
          <Card>
            <div className="card__head">File and Folder Tasks</div>
            <div className="card__body">
              <PaneLink onClick={() => createIn(path, 'folder')}>Make a new folder</PaneLink>
              <PaneLink onClick={() => createIn(path, 'file')}>Make a new text document</PaneLink>
              <PaneLink onClick={() => startTaskIn(path)}>Start a task in this folder</PaneLink>
              <PaneLink onClick={() => harness.files.reveal(path)}>Open this folder in Windows</PaneLink>
            </div>
          </Card>
          <Card>
            <div className="card__head">Other Places</div>
            <div className="card__body">
              <PaneLink disabled={!path} onClick={() => setPath(parentOf(path))}>
                Up one level
              </PaneLink>
              <PaneLink disabled={!path} onClick={() => setPath('')}>
                Desktop
              </PaneLink>
            </div>
          </Card>
          {picked && (
            <Card>
              <div className="card__head">Details</div>
              <div className="card__body">
                <b style={{ wordBreak: 'break-all' }}>{picked.name}</b>
                <div>{picked.kind === 'folder' ? 'File Folder' : isTextFile(picked.name) ? 'Text Document' : 'File'}</div>
                {picked.kind === 'file' && <div>Size: {picked.size < 1024 ? `${picked.size} bytes` : `${Math.ceil(picked.size / 1024)} KB`}</div>}
                <div>Modified: {new Date(picked.modified).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</div>
              </div>
            </Card>
          )}
        </Pane>
        <Grid
          onMouseDown={e => e.target === e.currentTarget && setSel(null)}
          onContextMenu={e => e.target === e.currentTarget && desktop.menu(e, folderMenu(path))}
        >
          {error && <div className="note">{error}</div>}
          {!error && entries.length === 0 && <div className="note">This folder is empty. Right-click to make something new.</div>}
          {entries.map(e => (
            <div
              key={e.path}
              className={`item ${sel === e.path ? 'sel' : ''}`}
              onMouseDown={() => setSel(e.path)}
              onDoubleClick={() => (e.kind === 'folder' ? setPath(e.path) : openEntry(e))}
              onContextMenu={ev => {
                setSel(e.path);
                desktop.menu(ev, [...entryMenu(e, () => setRenaming(e.path)).map(it => (it.bold && e.kind === 'folder' ? { ...it, onClick: () => setPath(e.path) } : it))]);
              }}
            >
              <img src={iconForEntry(e)} alt="" draggable={false} />
              {renaming === e.path ? (
                <NameEdit
                  value={e.name}
                  onDone={name => {
                    setRenaming(null);
                    if (name) renameEntry(e, name);
                  }}
                />
              ) : (
                <span>{e.name}</span>
              )}
            </div>
          ))}
        </Grid>
      </div>
      <StatusBar>
        <div className="cell grow">
          {entries.length} object{entries.length === 1 ? '' : 's'}
        </div>
      </StatusBar>
    </Face>
  );
}

const Address = styled.div`
  flex: 0 0 24px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 6px;
  border-bottom: 1px solid #aca899;
  background: linear-gradient(to right, #edede5 0%, #ede8cd 100%);
  .label {
    color: #7f7c73;
  }
  .box {
    flex: 1;
    height: 18px;
    line-height: 18px;
    padding: 0 5px;
    border: 1px solid #7f9db9;
    background: #fff;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`;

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
  }
  .item span {
    padding: 0 2px;
  }
  .item.sel span {
    background: #316ac5;
    color: #fff;
  }
  .item.sel img {
    opacity: 0.6;
  }
`;
